const crypto = require('crypto');
const mongoose = require('mongoose');
const Booking = require('./Booking.model');
const Trip = require('../trips/Trip.model');
const Seat = require('../seats/Seat.model');
const Payment = require('../payments/Payment.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const {
  getAuthenticatedBookingFilter,
  assertCanReadBooking,
  assertCanManageBooking,
} = require('../../utils/bookingAuthorization');
const {
  getOperatorTripPairs,
  applyOperatorBookingScope,
  assertOperatorOwnsTrip,
} = require('../../utils/operatorAuthorization');
const {
  normalizeSeatNumbers,
  claimSeatForBooking,
  releaseBookingSeatClaims,
} = require('../../utils/seatIntegrity');
const { acquireSeatLocks } = require('../seats/seats.controller');
const { PROVIDER_IDS } = require('../../services/inventory/InventoryProvider');
const { getInventoryProvider } = require('../../services/inventory/InventoryRegistry');
const { parsePagination, literalRegex } = require('../../utils/queryValidation');

const resolveExpectedBookingProviderId = (booking = null) =>
  booking?.provider || PROVIDER_IDS.LOCAL;

const assertBookingProviderMatch = (requestedProvider, booking = null) => {
  const expectedProviderId = resolveExpectedBookingProviderId(booking);
  if (requestedProvider === undefined || requestedProvider === null || requestedProvider === '') {
    return expectedProviderId;
  }
  if (typeof requestedProvider !== 'string') {
    throw new AppError('Inventory provider identifier must be a string.', 400);
  }
  const normalized = requestedProvider.trim().toLowerCase();
  if (!normalized) {
    return expectedProviderId;
  }
  const resolved = getInventoryProvider(normalized);
  if (resolved.getProviderId() !== expectedProviderId) {
    throw new AppError(
      `Booking operations currently require the "${expectedProviderId}" inventory provider.`,
      400
    );
  }
  return expectedProviderId;
};

const populateBookingById = (bookingId) =>
  Booking.findById(bookingId)
    .populate('tripId', 'tripCode departureDate departureTime arrivalDate arrivalTime fares status boardingPoints droppingPoints')
    .populate('busId', 'name busNumber busType amenities totalSeats layoutType deckType')
    .populate('operatorId', 'name contactPhone rating logo')
    .populate('routeId', 'sourceCity sourceState destinationCity destinationState distanceKm estimatedDurationMinutes');

const normalizeIdempotencyKey = (requestedIdempotencyKey) => {
  if (requestedIdempotencyKey === undefined || requestedIdempotencyKey === null) return undefined;
  if (
    typeof requestedIdempotencyKey !== 'string' ||
    !requestedIdempotencyKey.trim() ||
    requestedIdempotencyKey.length > 128
  ) {
    throw new AppError('Idempotency key must be a non-empty string of at most 128 characters.', 400);
  }
  return requestedIdempotencyKey.trim();
};

const validatePassengerList = (passengers) => {
  if (!Array.isArray(passengers) || passengers.length === 0) {
    throw new AppError('Please provide tripId and a list of passengers.', 400);
  }
  if (passengers.length > 6) {
    throw new AppError('Maximum of 6 passengers permitted per booking.', 400);
  }
  for (const p of passengers) {
    if (!p || typeof p.name !== 'string' || p.name.trim().length < 2) {
      throw new AppError('Each passenger must have a valid name (at least 2 characters).', 400);
    }
    const age = Number(p.age);
    if (!Number.isFinite(age) || age < 1 || age > 120) {
      throw new AppError('Each passenger age must be between 1 and 120.', 400);
    }
    const gender = typeof p.gender === 'string' ? p.gender.toLowerCase() : '';
    if (!['male', 'female', 'other'].includes(gender)) {
      throw new AppError('Each passenger gender must be male, female, or other.', 400);
    }
  }
};

const computeBookingTotals = (passengers, seats, trip) => {
  let totalBaseFare = 0;
  const enrichedPassengers = passengers.map((p) => {
    const seatNumber = p.seatNumber.trim().toUpperCase();
    const seatDoc = seats.find((s) => s.seatNumber === seatNumber);
    const fare = seatDoc ? seatDoc.fare : trip.fares.seater;
    totalBaseFare += fare;

    return {
      seatNumber,
      deck: seatDoc?.deck || 'lower',
      seatType: seatDoc?.seatType || 'seater',
      name: p.name.trim(),
      age: Number(p.age),
      gender: p.gender.toLowerCase(),
      fare,
    };
  });

  const gstAmount = Math.round(totalBaseFare * 0.05);
  const discountAmount = 0;
  const totalAmount = totalBaseFare + gstAmount - discountAmount;

  return { enrichedPassengers, totalBaseFare, gstAmount, discountAmount, totalAmount };
};

/**
 * @desc    Initiate a pending booking with atomic seat locks before payment
 * @route   POST /api/bookings/initiate
 * @access  Private (Authenticated User)
 */
const initiateBooking = asyncHandler(async (req, res, next) => {
  const {
    tripId,
    passengers,
    boardingPoint,
    droppingPoint,
    contactDetails,
    idempotencyKey: requestedIdempotencyKey,
  } = req.body;

  let idempotencyKey;
  try {
    idempotencyKey = normalizeIdempotencyKey(requestedIdempotencyKey);
  } catch (error) {
    return next(error);
  }

  if (!tripId || !passengers || !Array.isArray(passengers) || passengers.length === 0) {
    return next(new AppError('Please provide tripId and a list of passengers.', 400));
  }
  try {
    validatePassengerList(passengers);
  } catch (error) {
    return next(error);
  }
  if (!boardingPoint || !droppingPoint || !contactDetails) {
    return next(new AppError('Please provide boardingPoint, droppingPoint, and contactDetails.', 400));
  }

  let seatNumbers;
  try {
    seatNumbers = normalizeSeatNumbers(passengers.map((passenger) => passenger?.seatNumber));
  } catch (error) {
    return next(error);
  }

  const sortedRequestedSeats = [...seatNumbers].sort().join(',');

  if (idempotencyKey) {
    const existingBooking = await Booking.findOne({
      idempotencyKey,
      ...getAuthenticatedBookingFilter(req.user),
    });
    if (existingBooking) {
      if (existingBooking.bookingStatus === 'confirmed') {
        const populated = await populateBookingById(existingBooking._id);
        return sendSuccess(res, 200, 'Existing booking returned (idempotent).', { booking: populated });
      }
      const existingSeats = (existingBooking.passengers || [])
        .map((p) => p.seatNumber)
        .sort()
        .join(',');
      if (
        existingBooking.bookingStatus === 'pending' &&
        String(existingBooking.tripId) === String(tripId) &&
        existingSeats === sortedRequestedSeats
      ) {
        const lockNow = new Date();
        let lockResult;
        try {
          const retryProvider = getInventoryProvider(resolveExpectedBookingProviderId(existingBooking));
          lockResult = await retryProvider.lockSeats({
            tripId,
            seatNumbers,
            userId: req.user._id,
            userRole: req.user.role,
            operatorCompanyId: req.operatorCompanyId,
            now: lockNow,
          });
        } catch (error) {
          return next(error);
        }
        existingBooking.lockExpiresAt = lockResult.lockExpiresAt;
        await existingBooking.save();
        const populated = await populateBookingById(existingBooking._id);
        return sendSuccess(res, 200, 'Existing pending booking returned (idempotent).', {
          booking: populated,
          lockExpiresAt: lockResult.lockExpiresAt,
        });
      }
      return next(
        new AppError(
          'A booking attempt with this idempotency key already exists with a different status or selection.',
          409
        )
      );
    }
  }

  let inventoryProvider;
  try {
    const expectedProviderId = assertBookingProviderMatch(req.body?.provider);
    inventoryProvider = getInventoryProvider(expectedProviderId);
  } catch (error) {
    return next(error);
  }

  const trip = await Trip.findById(tripId);
  if (!trip || trip.status !== 'scheduled') {
    return next(new AppError('This trip is not open for new bookings.', 400));
  }

  if (req.user.role === 'operator') {
    try {
      await assertOperatorOwnsTrip(req.operatorCompanyId, trip);
    } catch (error) {
      return next(error);
    }
  }

  const seats = await Seat.find({ tripId, seatNumber: { $in: seatNumbers } });
  if (seats.length !== seatNumbers.length) {
    return next(new AppError('One or more selected seats do not exist on this bus.', 400));
  }

  const now = new Date();
  let lockResult;
  try {
    lockResult = await inventoryProvider.lockSeats({
      tripId,
      seatNumbers,
      userId: req.user._id,
      userRole: req.user.role,
      operatorCompanyId: req.operatorCompanyId,
      now,
      trip,
    });
  } catch (error) {
    return next(error);
  }

  const { enrichedPassengers, totalBaseFare, gstAmount, discountAmount, totalAmount } =
    computeBookingTotals(passengers, seats, trip);

  let booking;
  try {
    booking = await Booking.create({
      userId: req.user._id,
      tripId: trip._id,
      operatorId: trip.operatorId,
      busId: trip.busId,
      routeId: trip.routeId,
      passengers: enrichedPassengers,
      totalSeats: passengers.length,
      totalBaseFare,
      gstAmount,
      discountAmount,
      totalAmount,
      boardingPoint,
      droppingPoint,
      contactDetails,
      bookingStatus: 'pending',
      paymentStatus: 'pending',
      lockExpiresAt: lockResult.lockExpiresAt,
      idempotencyKey,
    });
  } catch (error) {
    if (lockResult.newlyLocked?.length) {
      await inventoryProvider.releaseLockBatch({
        tripId,
        seatNumbers: lockResult.newlyLocked,
        userId: req.user._id,
        lockToken: lockResult.lockToken,
      });
    }
    if (error.code === 11000 && idempotencyKey) {
      const existingBooking = await Booking.findOne({ userId: req.user._id, idempotencyKey });
      if (existingBooking?.bookingStatus === 'confirmed') {
        const populated = await populateBookingById(existingBooking._id);
        return sendSuccess(res, 200, 'Existing booking returned (idempotent).', { booking: populated });
      }
      return next(new AppError('A booking attempt with this idempotency key already exists.', 409));
    }
    throw error;
  }

  await logAuditAction({
    req,
    action: 'BOOKING_CREATE',
    entityType: 'Booking',
    entityId: booking._id,
    details: {
      pnr: booking.pnr,
      totalSeats: booking.totalSeats,
      seats: seatNumbers,
      amount: totalAmount,
      status: 'pending',
    },
  });

  const populatedBooking = await populateBookingById(booking._id);
  sendSuccess(res, 201, 'Pending booking initiated.', {
    booking: populatedBooking,
    lockExpiresAt: lockResult.lockExpiresAt,
  });
});

/**
 * @desc    Confirm a pending booking after payment verification and capture
 * @route   POST /api/bookings/:id/confirm
 * @access  Private (Booking Owner or Admin)
 */
const confirmBooking = asyncHandler(async (req, res, next) => {
  const { razorpayOrderId, razorpayPaymentId } = req.body || {};

  const booking = await Booking.findById(req.params.id);
  await assertCanManageBooking(req.user, booking, req.operatorCompanyId);

  if (booking.bookingStatus === 'confirmed') {
    const populatedBooking = await populateBookingById(booking._id);
    const existingPayment = booking.paymentId ? await Payment.findById(booking.paymentId) : null;
    return sendSuccess(res, 200, 'Booking already confirmed (idempotent).', {
      booking: populatedBooking,
      payment: existingPayment
        ? {
          _id: existingPayment._id,
          bookingId: existingPayment.bookingId,
          amount: existingPayment.amount,
          currency: existingPayment.currency,
          status: existingPayment.status,
        }
        : null,
    });
  }

  if (booking.bookingStatus === 'cancelled') {
    return next(new AppError('Cannot confirm a cancelled booking.', 409));
  }

  const paymentFilter = {
    userId: booking.userId,
    status: 'captured',
    amount: booking.totalAmount,
  };
  if (booking.paymentId) {
    paymentFilter._id = booking.paymentId;
  } else if (razorpayOrderId && razorpayPaymentId) {
    paymentFilter.razorpayOrderId = razorpayOrderId;
    paymentFilter.razorpayPaymentId = razorpayPaymentId;
  } else {
    return next(new AppError('Payment must be verified before confirming the booking.', 402));
  }

  const verifiedPayment = await Payment.findOne(paymentFilter);
  if (!verifiedPayment) {
    return next(new AppError('Payment must be verified before confirming the booking.', 402));
  }
  if (verifiedPayment.bookingId && String(verifiedPayment.bookingId) !== String(booking._id)) {
    return next(new AppError('This payment is already linked to another booking.', 409));
  }

  if (booking.bookingStatus === 'failed') {
    const recStatus = booking.reconciliation?.status;
    const message = recStatus === 'refund_required' || recStatus === 'manual_refund_pending'
      ? `Booking ${booking.pnr} could not claim seats after payment capture and requires refund reconciliation.`
      : `Booking ${booking.pnr} has failed and cannot be confirmed.`;
    return next(new AppError(message, 409));
  }

  // Ensure the captured payment is always linked to this booking before claiming inventory.
  if (!verifiedPayment.bookingId) {
    verifiedPayment.bookingId = booking._id;
    await verifiedPayment.save();
  }
  if (!booking.paymentId) {
    booking.paymentId = verifiedPayment._id;
    await booking.save();
  }

  const expectedProviderId = resolveExpectedBookingProviderId(booking);
  try {
    assertBookingProviderMatch(req.body?.provider, booking);
  } catch (error) {
    return next(error);
  }

  const now = new Date();
  const seatNumbers = booking.passengers.map((p) => p.seatNumber);
  let inventoryProvider = null;
  let seatsReserved = false;

  try {
    inventoryProvider = getInventoryProvider(expectedProviderId);
    await inventoryProvider.reserveBookedSeats({
      tripId: booking.tripId,
      passengers: booking.passengers,
      totalSeats: booking.totalSeats,
      userId: booking.userId,
      bookingId: booking._id,
      pnr: booking.pnr,
      now,
    });
    seatsReserved = true;

    booking.paymentId = verifiedPayment._id;
    booking.paymentStatus = 'paid';
    booking.bookingStatus = 'confirmed';
    booking.lockExpiresAt = null;
    booking.reconciliation = { status: 'none', reason: '', failedAt: null, resolvedAt: null };
    await booking.save();
  } catch (error) {
    if (seatsReserved && inventoryProvider) {
      await Promise.allSettled([
        inventoryProvider.releaseBookedSeats({
          tripId: booking.tripId,
          bookingId: booking._id,
          seatNumbers,
          seatCount: booking.totalSeats,
        }),
      ]);
    }

    // Preserve captured payment link so payment is NEVER orphaned.
    booking.bookingStatus = 'failed';
    booking.paymentStatus = 'paid';
    booking.paymentId = verifiedPayment._id;
    booking.reconciliation = {
      status: 'refund_required',
      reason: error.message || 'Seat claim failed after payment capture.',
      failedAt: new Date(),
      resolvedAt: null,
    };
    await booking.save();

    await logAuditAction({
      req,
      action: 'BOOKING_FAIL',
      entityType: 'Booking',
      entityId: booking._id,
      details: {
        pnr: booking.pnr,
        paymentId: String(verifiedPayment._id),
        reconciliationStatus: 'refund_required',
        reason: error.message,
      },
    });

    return next(error);
  }

  await logAuditAction({
    req,
    action: 'BOOKING_CONFIRM',
    entityType: 'Booking',
    entityId: booking._id,
    details: {
      pnr: booking.pnr,
      totalSeats: booking.totalSeats,
      seats: seatNumbers,
      amount: booking.totalAmount,
    },
  });

  const populatedBooking = await populateBookingById(booking._id);
  sendSuccess(res, 200, 'Booking confirmed successfully!', {
    booking: populatedBooking,
    payment: {
      _id: verifiedPayment._id,
      bookingId: verifiedPayment.bookingId,
      amount: verifiedPayment.amount,
      currency: verifiedPayment.currency,
      status: verifiedPayment.status,
    },
  });
});

/**
 * @desc    Recover or initiate refund reconciliation for a failed booking with a captured payment
 * @route   POST /api/bookings/:id/recover-refund
 * @access  Private (Booking Owner or Admin)
 */
const recoverFailedBookingRefund = asyncHandler(async (req, res, next) => {
  const booking = await Booking.findById(req.params.id);
  await assertCanManageBooking(req.user, booking, req.operatorCompanyId);

  if (booking.bookingStatus !== 'failed' || booking.paymentStatus !== 'paid') {
    return next(new AppError('This booking does not require failed-payment recovery.', 409));
  }

  const payment = await Payment.findById(booking.paymentId);
  if (!payment || String(payment.bookingId) !== String(booking._id)) {
    return next(new AppError('Linked captured payment record could not be verified.', 409));
  }

  if (booking.reconciliation?.status === 'simulated_refunded' || booking.reconciliation?.status === 'resolved') {
    return sendSuccess(res, 200, 'Refund reconciliation already recorded.', {
      booking,
      reconciliation: booking.reconciliation,
    });
  }

  if (payment.gateway === 'test_simulation') {
    const refundId = `REF-${crypto.randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase()}`;
    const processedAt = new Date();
    payment.status = 'refunded';
    payment.refund = {
      refundId,
      cancellationId: null,
      amount: payment.amount,
      status: 'processed',
      processedAt,
    };
    await payment.save();

    booking.paymentStatus = 'refunded';
    booking.reconciliation = {
      ...booking.reconciliation,
      status: 'simulated_refunded',
      resolvedAt: processedAt,
    };
    await booking.save();

    await logAuditAction({
      req,
      action: 'PAYMENT_RECONCILE',
      entityType: 'Booking',
      entityId: booking._id,
      details: { pnr: booking.pnr, gateway: 'test_simulation', refundId, amount: payment.amount },
    });

    return sendSuccess(res, 200, 'Simulated refund recorded for failed booking.', {
      booking,
      refund: payment.refund,
      reconciliation: booking.reconciliation,
    });
  }

  // For real Razorpay payments, do not falsely claim a gateway refund completed locally.
  booking.reconciliation = {
    ...booking.reconciliation,
    status: 'manual_refund_pending',
  };
  await booking.save();

  await logAuditAction({
    req,
    action: 'PAYMENT_RECONCILE',
    entityType: 'Booking',
    entityId: booking._id,
    details: {
      pnr: booking.pnr,
      gateway: 'razorpay',
      razorpayPaymentId: payment.razorpayPaymentId,
      status: 'manual_refund_pending',
    },
  });

  sendSuccess(res, 200, 'Razorpay payment marked for manual refund reconciliation.', {
    booking,
    reconciliation: booking.reconciliation,
  });
});

/**
 * @desc    Create a confirmed bus booking (Passenger Journey & Concurrency Check)
 * @route   POST /api/bookings
 * @access  Private (Authenticated User)
 */
const createBooking = asyncHandler(async (req, res, next) => {
  const {
    tripId,
    passengers,
    boardingPoint,
    droppingPoint,
    contactDetails,
    idempotencyKey: requestedIdempotencyKey,
    razorpayPaymentId,
    razorpayOrderId,
  } = req.body;

  let idempotencyKey;
  try {
    idempotencyKey = normalizeIdempotencyKey(requestedIdempotencyKey);
  } catch (error) {
    return next(error);
  }

  // 1. Idempotency Check (prevents duplicate submission on network retries)
  if (idempotencyKey) {
    const existingBooking = await Booking.findOne({
      idempotencyKey,
      ...getAuthenticatedBookingFilter(req.user),
    })
      .populate('tripId')
      .populate('busId')
      .populate('operatorId')
      .populate('routeId');

    if (existingBooking) {
      if (existingBooking.bookingStatus !== 'confirmed') {
        return next(new AppError('A booking request with this idempotency key is already being processed or has failed.', 409));
      }
      return sendSuccess(res, 200, 'Existing booking returned (idempotent).', {
        booking: existingBooking,
      });
    }
  }

  // 2. Validate Inputs
  if (!tripId || !passengers || !Array.isArray(passengers) || passengers.length === 0) {
    return next(new AppError('Please provide tripId and a list of passengers.', 400));
  }

  if (passengers.length > 6) {
    return next(new AppError('Maximum of 6 passengers permitted per booking.', 400));
  }

  if (!boardingPoint || !droppingPoint || !contactDetails) {
    return next(new AppError('Please provide boardingPoint, droppingPoint, and contactDetails.', 400));
  }

  const trip = await Trip.findById(tripId);
  if (!trip || trip.status !== 'scheduled') {
    return next(new AppError('This trip is not open for new bookings.', 400));
  }

  if (req.user.role === 'operator') {
    try {
      await assertOperatorOwnsTrip(req.operatorCompanyId, trip);
    } catch (error) {
      return next(error);
    }
  }

  let seatNumbers;
  try {
    seatNumbers = normalizeSeatNumbers(passengers.map((passenger) => passenger?.seatNumber));
  } catch (error) {
    return next(error);
  }

  // 3. Concurrency & Seat Integrity Check
  const seats = await Seat.find({
    tripId,
    seatNumber: { $in: seatNumbers },
  });

  if (seats.length !== seatNumbers.length) {
    return next(new AppError('One or more selected seats do not exist on this bus.', 400));
  }

  const now = new Date();
  for (const s of seats) {
    if (s.status === 'booked') {
      return next(
        new AppError(
          `Seat ${s.seatNumber} has already been confirmed by another passenger.`,
          409 // Conflict
        )
      );
    }

    // If locked, must be locked by the CURRENT user and not expired
    if (
      s.status === 'locked' &&
      s.lockExpiresAt > now &&
      String(s.lockedBy) !== String(req.user._id)
    ) {
      return next(
        new AppError(
          `Seat ${s.seatNumber} is temporarily reserved by another passenger.`,
          409 // Conflict
        )
      );
    }
  }

  // 4. Calculate Fares
  const { enrichedPassengers, totalBaseFare, gstAmount, discountAmount, totalAmount } =
    computeBookingTotals(passengers, seats, trip);

  const verifiedPayment = await Payment.findOne({
    userId: req.user._id,
    razorpayOrderId,
    razorpayPaymentId,
    status: 'captured',
    amount: totalAmount,
  });
  if (!verifiedPayment) {
    return next(new AppError('Payment must be verified before confirming the booking.', 402));
  }
  if (verifiedPayment.bookingId) {
    return next(new AppError('This payment is already linked to a booking.', 409));
  }

  // Persist a pending reservation first. The status becomes confirmed only
  // after every seat is claimed and the trip counter/payment link are updated.
  let booking;
  try {
    booking = await Booking.create({
      userId: req.user._id,
      tripId: trip._id,
      operatorId: trip.operatorId,
      busId: trip.busId,
      routeId: trip.routeId,
      passengers: enrichedPassengers,
      totalSeats: passengers.length,
      totalBaseFare,
      gstAmount,
      discountAmount,
      totalAmount,
      boardingPoint,
      droppingPoint,
      contactDetails,
      bookingStatus: 'pending',
      paymentStatus: 'pending',
      idempotencyKey,
    });
  } catch (error) {
    if (error.code === 11000 && idempotencyKey) {
      const existingBooking = await Booking.findOne({ userId: req.user._id, idempotencyKey })
        .populate('tripId')
        .populate('busId')
        .populate('operatorId')
        .populate('routeId');
      if (existingBooking?.bookingStatus === 'confirmed') {
        return sendSuccess(res, 200, 'Existing booking returned (idempotent).', { booking: existingBooking });
      }
      if (existingBooking) {
        return next(new AppError('A booking request with this idempotency key is already being processed or has failed.', 409));
      }
      if (error.keyPattern?.idempotencyKey) {
        return next(new AppError('This idempotency key is already in use.', 409));
      }
    }
    throw error;
  }

  const claimedSeats = [];
  let tripCounterUpdated = false;
  try {
    // Each write is conditional on the seat still being available, expired, or
    // actively locked by this customer. A competing request can claim none of
    // the same seats after this write succeeds.
    for (const passenger of enrichedPassengers) {
      const claimed = await claimSeatForBooking({
        Seat,
        tripId,
        seatNumber: passenger.seatNumber,
        userId: req.user._id,
        bookingId: booking._id,
        passenger: { name: passenger.name, age: passenger.age, gender: passenger.gender },
        now,
      });
      if (!claimed) {
        throw new AppError(`Seat ${passenger.seatNumber} is no longer available. Please choose another seat.`, 409);
      }
      claimedSeats.push(passenger.seatNumber);
    }

    const updatedTrip = await Trip.findOneAndUpdate(
      { _id: trip._id, status: 'scheduled', availableSeats: { $gte: passengers.length } },
      { $inc: { availableSeats: -passengers.length } },
      { new: true }
    );
    if (!updatedTrip) {
      throw new AppError('Trip availability changed. Please refresh the seat layout and try again.', 409);
    }
    tripCounterUpdated = true;

    // Link the already verified payment; never create a second payment record.
    verifiedPayment.bookingId = booking._id;
    await verifiedPayment.save();

    booking.paymentId = verifiedPayment._id;
    booking.paymentStatus = 'paid';
    booking.bookingStatus = 'confirmed';
    await booking.save();
  } catch (error) {
    const cleanup = [
      releaseBookingSeatClaims({ Seat, tripId, bookingId: booking._id, seatNumbers: claimedSeats }),
      ...(tripCounterUpdated
        ? [Trip.updateOne({ _id: trip._id }, { $inc: { availableSeats: passengers.length } })]
        : []),
      Payment.updateOne(
        { _id: verifiedPayment._id, bookingId: booking._id },
        { $set: { bookingId: null } }
      ),
    ];
    const cleanupResults = await Promise.allSettled(cleanup);
    verifiedPayment.bookingId = null;
    booking.bookingStatus = 'failed';
    booking.paymentStatus = 'pending';
    booking.paymentId = null;
    try {
      await booking.save();
    } catch {
      return next(new AppError('Booking finalization failed and requires support review.', 500));
    }
    if (cleanupResults.some((result) => result.status === 'rejected')) {
      return next(new AppError('Booking finalization failed and requires support review.', 500));
    }
    return next(error);
  }

  // 9. Log Material Audit Action
  await logAuditAction({
    req,
    action: 'BOOKING_CONFIRM',
    entityType: 'Booking',
    entityId: booking._id,
    details: {
      pnr: booking.pnr,
      totalSeats: booking.totalSeats,
      seats: seatNumbers,
      amount: totalAmount,
    },
  });

  const populatedBooking = await populateBookingById(booking._id);

  sendSuccess(res, 201, 'Booking confirmed successfully!', {
    booking: populatedBooking,
    payment: {
      _id: verifiedPayment._id,
      bookingId: verifiedPayment.bookingId,
      amount: verifiedPayment.amount,
      currency: verifiedPayment.currency,
      status: verifiedPayment.status,
    },
  });
});

/**
 * @desc    Get booking details by ID
 * @route   GET /api/bookings/:id
 * @access  Private
 */
const getBookingById = asyncHandler(async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return next(new AppError('Invalid booking identifier.', 400));
  }
  const booking = await Booking.findById(req.params.id)
    .populate('tripId', 'tripCode departureDate departureTime arrivalDate arrivalTime fares status boardingPoints droppingPoints')
    .populate('busId', 'name busNumber busType amenities totalSeats layoutType deckType')
    .populate('operatorId', 'name contactPhone rating logo')
    .populate('routeId', 'sourceCity sourceState destinationCity destinationState distanceKm estimatedDurationMinutes')
    .populate('paymentId', 'amount currency status gateway refund createdAt updatedAt');

  await assertCanReadBooking(req.user, booking, req.operatorCompanyId);

  sendSuccess(res, 200, 'Booking retrieved successfully.', { booking });
});

/**
 * @desc    Get booking by unique PNR
 * @route   GET /api/bookings/pnr/:pnr
 * @access  Public / Private
 */
const getBookingByPNR = asyncHandler(async (req, res, next) => {
  const booking = await Booking.findOne({ pnr: req.params.pnr.trim().toUpperCase() })
    .select(
      'pnr bookingStatus tripId busId operatorId routeId passengers.seatNumber passengers.deck passengers.seatType boardingPoint.pointName boardingPoint.time droppingPoint.pointName droppingPoint.time'
    )
    .populate('tripId', 'tripCode departureDate departureTime arrivalDate arrivalTime')
    .populate('busId', 'name busNumber busType')
    .populate('operatorId', 'name')
    .populate('routeId', 'sourceCity sourceState destinationCity destinationState');

  if (!booking) {
    return next(new AppError(`No booking found with PNR ${req.params.pnr}.`, 404));
  }

  const asObject = (value) => value?.toObject ? value.toObject() : value;
  const pick = (value, fields) => {
    const object = asObject(value);
    if (!object) return null;
    return Object.fromEntries(fields
      .filter((field) => object[field] !== undefined && object[field] !== null)
      .map((field) => [field, object[field]]));
  };
  const publicBooking = {
    pnr: booking.pnr,
    bookingStatus: booking.bookingStatus,
    tripId: pick(booking.tripId, ['tripCode', 'departureDate', 'departureTime', 'arrivalDate', 'arrivalTime']),
    busId: pick(booking.busId, ['name', 'busNumber', 'busType']),
    operatorId: pick(booking.operatorId, ['name']),
    routeId: pick(booking.routeId, ['sourceCity', 'sourceState', 'destinationCity', 'destinationState']),
    passengers: (booking.passengers || []).map((passenger) =>
      pick(passenger, ['seatNumber', 'deck', 'seatType'])
    ),
    boardingPoint: pick(booking.boardingPoint, ['pointName', 'time']),
    droppingPoint: pick(booking.droppingPoint, ['pointName', 'time']),
  };

  sendSuccess(res, 200, 'Booking details retrieved by PNR.', { booking: publicBooking });
});

/**
 * @desc    Get all bookings for logged-in customer
 * @route   GET /api/bookings/my-bookings
 * @access  Private (Customer)
 */
const getMyBookings = asyncHandler(async (req, res) => {
  const bookings = await Booking.find(getAuthenticatedBookingFilter(req.user))
    .populate('tripId')
    .populate('busId', 'name busNumber busType amenities')
    .populate('operatorId', 'name contactPhone rating')
    .populate('routeId', 'sourceCity destinationCity')
    .sort({ createdAt: -1 });

  sendSuccess(res, 200, 'User bookings retrieved successfully.', {
    count: bookings.length,
    bookings,
  });
});

/**
 * @desc    Get all bookings (Admin/Operator dashboard)
 * @route   GET /api/bookings
 * @access  Private (Admin or Operator)
 */
const getAllBookings = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 15 });

  const query = {};

  if (req.user.role === 'operator') {
    const pairs = await getOperatorTripPairs(req.operatorCompanyId);
    applyOperatorBookingScope(query, pairs);
  } else if (req.query.operatorId) {
    if (!mongoose.isValidObjectId(req.query.operatorId)) {
      throw new AppError('operatorId must be a valid identifier.', 400);
    }
    query.operatorId = req.query.operatorId;
  }

  if (req.query.tripId) {
    if (!mongoose.isValidObjectId(req.query.tripId)) {
      throw new AppError('tripId must be a valid identifier.', 400);
    }
    query.tripId = req.query.tripId;
  }

  if (req.query.status) {
    if (typeof req.query.status !== 'string' || !Booking.schema.path('bookingStatus').enumValues.includes(req.query.status)) {
      throw new AppError('status is not supported.', 400);
    }
    query.bookingStatus = req.query.status;
  }

  if (req.query.search) {
    const searchRegex = literalRegex(req.query.search);
    if (searchRegex) {
      query.$or = [
        { pnr: searchRegex },
        { 'contactDetails.email': searchRegex },
        { 'contactDetails.phone': searchRegex },
        { 'passengers.name': searchRegex },
      ];
    }
  }

  const [bookings, total] = await Promise.all([
    Booking.find(query)
      .populate('userId', 'name email phone')
      .populate('operatorId', 'name')
      .populate('busId', 'name busNumber')
      .populate('routeId', 'sourceCity destinationCity')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Booking.countDocuments(query),
  ]);

  sendSuccess(res, 200, 'Bookings directory retrieved successfully.', {
    bookings,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
  });
});

module.exports = {
  initiateBooking,
  confirmBooking,
  recoverFailedBookingRefund,
  createBooking,
  getBookingById,
  getBookingByPNR,
  getMyBookings,
  getAllBookings,
};
