const crypto = require('crypto');
const Cancellation = require('./Cancellation.model');
const Booking = require('../bookings/Booking.model');
const Payment = require('../payments/Payment.model');
const Trip = require('../trips/Trip.model');
const Seat = require('../seats/Seat.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const { assertCanManageBooking } = require('../../utils/bookingAuthorization');
const { combineDepartureDateTime } = require('../../utils/dateTime');
const { syncFoodOrdersForBookingCancellation } = require('../food/foodOrderSync.service');
const {
  getOperatorTripPairs,
  getOperatorBookingFilter,
} = require('../../utils/operatorAuthorization');

/**
 * Helper to compute refund according to operator policy and hours left
 */
const evaluateCancellationPolicy = (departureDate, departureTime, policy, totalAmount) => {
  const departureDateTime = combineDepartureDateTime(departureDate, departureTime);

  const now = new Date();
  const diffMs = departureDateTime.getTime() - now.getTime();
  const hoursBefore = diffMs / (1000 * 60 * 60);

  const configured = {
    fullRefundHours: policy?.fullRefundHours ?? 24,
    partialRefundHours: policy?.partialRefundHours ?? 12,
    noRefundHours: policy?.noRefundHours ?? 4,
    cancellationChargePercent: policy?.cancellationChargePercent ?? 10,
  };
  const validPolicy = Object.values(configured).every(Number.isFinite) &&
    configured.fullRefundHours >= configured.partialRefundHours &&
    configured.partialRefundHours >= configured.noRefundHours &&
    configured.noRefundHours >= 0 &&
    configured.cancellationChargePercent >= 0 &&
    configured.cancellationChargePercent <= 100;
  const {
    fullRefundHours: fullHours,
    partialRefundHours: partialHours,
    noRefundHours,
    cancellationChargePercent: standardFeePercent,
  } = validPolicy
    ? configured
    : { fullRefundHours: 24, partialRefundHours: 12, noRefundHours: 4, cancellationChargePercent: 10 };

  let refundPercent = 0;
  let ruleApplied = '';

  if (hoursBefore >= fullHours) {
    refundPercent = 100 - standardFeePercent; // e.g., 90% refund
    ruleApplied = `More than ${fullHours} hrs before departure (${refundPercent}% refund, ${standardFeePercent}% service charge)`;
  } else if (hoursBefore >= partialHours) {
    refundPercent = 50; // 50% refund
    ruleApplied = `Between ${partialHours} and ${fullHours} hrs before departure (50% refund)`;
  } else if (hoursBefore >= noRefundHours) {
    refundPercent = 25; // 25% refund
    ruleApplied = `Between ${noRefundHours} and ${partialHours} hrs before departure (25% refund)`;
  } else {
    refundPercent = 0; // 0% refund
    ruleApplied = `Less than ${noRefundHours} hrs before departure (Non-refundable)`;
  }

  const refundAmount = Math.round((totalAmount * refundPercent) / 100);
  const cancellationCharge = totalAmount - refundAmount;

  return {
    hoursBeforeDeparture: Math.max(0, Math.round(hoursBefore * 10) / 10),
    isPastDeparture: diffMs <= 0,
    refundPercentage: refundPercent,
    cancellationCharge,
    refundAmount,
    ruleApplied,
  };
};

const simulateRefund = (amount, refundReference) => {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Simulated refund amount must be greater than zero.');
  }
  return refundReference || `REF-${crypto.randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase()}`;
};

const applyRefundToPayment = (payment, refundAmount, refundTransactionId, cancellationId, processedAt = new Date()) => {
  if (
    !payment ||
    !Number.isFinite(refundAmount) ||
    refundAmount <= 0 ||
    refundAmount > Number(payment.amount) ||
    !['captured', 'refunded'].includes(payment.status)
  ) {
    throw new Error('A captured payment is required before processing this refund.');
  }
  if (payment.refund?.status === 'processed') {
    if (
      payment.refund.refundId === refundTransactionId &&
      Number(payment.refund.amount) === refundAmount &&
      (!cancellationId || String(payment.refund.cancellationId) === String(cancellationId))
    ) return payment;
    throw new Error('A refund has already been processed for this payment.');
  }
  if (payment.refund?.status === 'pending' && payment.refund.refundId !== refundTransactionId) {
    throw new Error('A different refund is already pending for this payment.');
  }
  payment.status = refundAmount >= Number(payment.amount) ? 'refunded' : 'captured';
  payment.refund = {
    refundId: refundTransactionId,
    amount: refundAmount,
    status: 'processed',
    cancellationId: cancellationId || payment.refund?.cancellationId || null,
    processedAt,
  };
  return payment;
};

const findLinkedPayment = (booking, paymentId) => Payment.findOne({
  ...(paymentId ? { _id: paymentId } : {}),
  bookingId: booking._id,
  userId: booking.userId,
});

const processPendingRefund = async (booking, cancellation, payment) => {
  if (!payment || String(payment.bookingId) !== String(booking._id) || String(payment.userId) !== String(booking.userId)) {
    throw new AppError('The captured payment for this booking could not be verified.', 409);
  }
  if (booking.paymentId && String(booking.paymentId) !== String(payment._id)) {
    throw new AppError('The booking and payment references do not match.', 409);
  }
  const refundAmount = Number(cancellation.refundAmount);
  if (!Number.isFinite(refundAmount) || refundAmount <= 0 || refundAmount > Number(payment.amount)) {
    throw new AppError('The calculated refund does not match the captured payment.', 409);
  }

  let currentPayment = payment;
  const currentRefundStatus = currentPayment.refund?.status || 'none';
  const currentCancellationId = currentPayment.refund?.cancellationId;
  if (currentRefundStatus === 'none') {
    currentPayment = await Payment.findOneAndUpdate(
      {
        _id: payment._id,
        bookingId: booking._id,
        userId: booking.userId,
        status: 'captured',
        'refund.status': { $in: ['none', null] },
        amount: { $gte: refundAmount },
      },
      {
        $set: {
          'refund.refundId': cancellation.refundTransactionId,
          'refund.cancellationId': cancellation._id,
          'refund.amount': refundAmount,
          'refund.status': 'pending',
          'refund.processedAt': null,
        },
      },
      { new: true, runValidators: true }
    );
    if (!currentPayment) {
      currentPayment = await findLinkedPayment(booking, payment._id);
    }
  } else if (currentRefundStatus === 'failed') {
    if (
      String(currentCancellationId) !== String(cancellation._id) ||
      currentPayment.refund?.refundId !== cancellation.refundTransactionId ||
      Number(currentPayment.refund?.amount) !== refundAmount
    ) {
      throw new AppError('A different failed refund is associated with this payment.', 409);
    }
    currentPayment = await Payment.findOneAndUpdate(
      {
        _id: payment._id,
        bookingId: booking._id,
        userId: booking.userId,
        'refund.status': 'failed',
        'refund.cancellationId': cancellation._id,
        'refund.refundId': cancellation.refundTransactionId,
        'refund.amount': refundAmount,
      },
      { $set: { 'refund.status': 'pending', 'refund.processedAt': null } },
      { new: true, runValidators: true }
    );
    if (!currentPayment) {
      currentPayment = await findLinkedPayment(booking, payment._id);
    }
  }

  if (!currentPayment) {
    throw new AppError('Refund state changed while cancellation was processing. Retry safely.', 409);
  }
  if (currentPayment.refund?.status === 'processed') {
    if (
      String(currentPayment.refund.cancellationId) !== String(cancellation._id) ||
      currentPayment.refund.refundId !== cancellation.refundTransactionId ||
      Number(currentPayment.refund.amount) !== refundAmount
    ) {
      throw new AppError('A different refund has already been processed for this payment.', 409);
    }
    return currentPayment;
  }
  if (
    currentPayment.refund?.status !== 'pending' ||
    String(currentPayment.refund.cancellationId) !== String(cancellation._id) ||
    currentPayment.refund.refundId !== cancellation.refundTransactionId ||
    Number(currentPayment.refund.amount) !== refundAmount
  ) {
    throw new AppError('Refund state changed while cancellation was processing. Retry safely.', 409);
  }

  // This project uses a local simulated refund. The durable pending reference is
  // reused on retry so the same cancellation cannot create a second refund.
  simulateRefund(refundAmount, cancellation.refundTransactionId);
  const updatedPayment = await Payment.findOneAndUpdate(
    {
      _id: payment._id,
      bookingId: booking._id,
      userId: booking.userId,
      'refund.status': 'pending',
      'refund.cancellationId': cancellation._id,
      'refund.refundId': cancellation.refundTransactionId,
      'refund.amount': refundAmount,
    },
    {
      $set: {
        status: refundAmount >= Number(payment.amount) ? 'refunded' : 'captured',
        'refund.status': 'processed',
        'refund.processedAt': new Date(),
      },
    },
    { new: true, runValidators: true }
  );
  if (updatedPayment) return updatedPayment;

  const latestPayment = await findLinkedPayment(booking, payment._id);
  if (
    latestPayment?.refund?.status === 'processed' &&
    String(latestPayment.refund.cancellationId) === String(cancellation._id) &&
    latestPayment.refund.refundId === cancellation.refundTransactionId &&
    Number(latestPayment.refund.amount) === refundAmount
  ) return latestPayment;
  throw new AppError('Refund state changed while cancellation was processing. Retry safely.', 409);
};

const assertTripEligibleForCancellation = (trip, policyEvaluation) => {
  if (!trip) {
    throw new AppError('Associated trip could not be found.', 404);
  }
  if (trip.status && ['in-transit', 'completed', 'cancelled'].includes(trip.status)) {
    throw new AppError(
      'Cannot cancel a booking for a trip that is already in transit, completed, or cancelled.',
      409
    );
  }
  if (policyEvaluation.isPastDeparture) {
    throw new AppError('Cannot cancel a booking after the scheduled departure time has passed.', 409);
  }
};

/**
 * @desc    Preview refund calculation before user confirms
 * @route   GET /api/cancellations/estimate/:bookingId
 * @access  Private
 */
const estimateRefund = asyncHandler(async (req, res, next) => {
  const booking = await Booking.findById(req.params.bookingId)
    .populate('tripId')
    .populate('operatorId');

  if (!booking) {
    return next(new AppError('Booking not found.', 404));
  }

  try {
    await assertCanManageBooking(req.user, booking, req.operatorCompanyId);
  } catch (error) {
    return next(error);
  }

  if (booking.bookingStatus === 'cancelled') {
    return next(new AppError('This booking has already been cancelled.', 400));
  }
  if (booking.bookingStatus !== 'confirmed') {
    return next(new AppError('Only confirmed bookings can be cancelled.', 409));
  }

  const trip = booking.tripId;
  const operator = booking.operatorId;

  const estimate = evaluateCancellationPolicy(
    trip.departureDate,
    trip.departureTime,
    operator?.cancellationPolicy,
    booking.totalAmount
  );

  try {
    assertTripEligibleForCancellation(trip, estimate);
  } catch (error) {
    return next(error);
  }

  sendSuccess(res, 200, 'Cancellation refund estimate calculated.', {
    bookingId: booking._id,
    pnr: booking.pnr,
    totalBookingAmount: booking.totalAmount,
    estimate,
  });
});

/**
 * @desc    Cancel booking, process simulated refund, and release seats
 * @route   POST /api/cancellations
 * @access  Private
 */
const cancelBooking = asyncHandler(async (req, res, next) => {
  const { bookingId, reason } = req.body;

  if (!bookingId) {
    return next(new AppError('Please provide bookingId to cancel.', 400));
  }

  const booking = await Booking.findById(bookingId)
    .populate('tripId')
    .populate('operatorId');

  if (!booking) {
    return next(new AppError('Booking not found.', 404));
  }

  try {
    await assertCanManageBooking(req.user, booking, req.operatorCompanyId);
  } catch (error) {
    return next(error);
  }

  const trip = booking.tripId;
  const operator = booking.operatorId;
  const seatNumbersToRelease = booking.passengers.map((p) => p.seatNumber);
  let cancellation = await Cancellation.findOne({ bookingId: booking._id });
  let payment = null;

  if (cancellation?.processingStatus === 'completed' && booking.bookingStatus === 'cancelled') {
    const foodOrderSync = await syncFoodOrdersForBookingCancellation({ booking, cancellation, req });
    const hasSyncFailure = ['failed', 'partial_failure'].includes(foodOrderSync.status);
    return sendSuccess(
      res,
      200,
      hasSyncFailure
        ? 'Booking cancellation already processed, but food order synchronization had failures and needs retry.'
        : 'Booking cancellation already processed.',
      {
        cancellation,
        booking,
        duplicate: true,
        foodOrderSync,
      }
    );
  }

  if (!cancellation) {
    if (booking.bookingStatus !== 'confirmed' || booking.paymentStatus !== 'paid') {
      return next(new AppError('Only confirmed, paid bookings can be cancelled.', 409));
    }

    const policy = evaluateCancellationPolicy(
      trip.departureDate,
      trip.departureTime,
      operator?.cancellationPolicy,
      booking.totalAmount
    );
    try {
      assertTripEligibleForCancellation(trip, policy);
    } catch (error) {
      return next(error);
    }

    payment = await findLinkedPayment(booking, booking.paymentId);
    if (
      (payment && (
        String(payment.bookingId) !== String(booking._id) ||
        String(payment.userId) !== String(booking.userId) ||
        (booking.paymentId && String(booking.paymentId) !== String(payment._id))
      )) ||
      (policy.refundAmount > 0 && (
        !payment ||
        payment.status !== 'captured' ||
        Number(booking.totalAmount) > Number(payment.amount)
      ))
    ) {
      return next(new AppError('A matching captured payment is required before processing this cancellation refund.', 409));
    }

    const refundTransactionId = policy.refundAmount > 0
      ? simulateRefund(policy.refundAmount)
      : null;
    try {
      cancellation = await Cancellation.create({
        bookingId: booking._id,
        paymentId: payment?._id || null,
        pnr: booking.pnr,
        userId: booking.userId,
        tripId: trip._id,
        operatorId: booking.operatorId._id || booking.operatorId,
        seatsCancelled: seatNumbersToRelease,
        totalBookingAmount: booking.totalAmount,
        cancellationCharge: policy.cancellationCharge,
        refundAmount: policy.refundAmount,
        refundPercentage: policy.refundPercentage,
        refundStatus: policy.refundAmount > 0 ? 'pending' : 'processed',
        refundTransactionId,
        processingStatus: 'pending',
        seatCounterStatus: 'pending',
        reason: reason || 'Customer requested cancellation',
        policyDetails: {
          hoursBeforeDeparture: policy.hoursBeforeDeparture,
          ruleApplied: policy.ruleApplied,
        },
        cancellationDate: new Date(),
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      cancellation = await Cancellation.findOne({ bookingId: booking._id });
      if (!cancellation) throw error;
    }
  }

  if (booking.bookingStatus === 'cancelled' && cancellation.processingStatus === 'completed') {
    const foodOrderSync = await syncFoodOrdersForBookingCancellation({ booking, cancellation, req });
    const hasSyncFailure = ['failed', 'partial_failure'].includes(foodOrderSync.status);
    return sendSuccess(
      res,
      200,
      hasSyncFailure
        ? 'Booking cancellation already processed, but food order synchronization had failures and needs retry.'
        : 'Booking cancellation already processed.',
      {
        cancellation,
        booking,
        duplicate: true,
        foodOrderSync,
      }
    );
  }

  if (cancellation.refundAmount > 0) {
    payment = await findLinkedPayment(booking, cancellation.paymentId || booking.paymentId);
    try {
      payment = await processPendingRefund(booking, cancellation, payment);
    } catch (error) {
      if (error instanceof AppError) return next(error);
      return next(new AppError('Refund processing is incomplete. Retry cancellation to safely resume.', 503));
    }
    cancellation.refundStatus = 'processed';
    await cancellation.save();
  }

  // Persist the number released before touching the denormalized trip counter.
  // If the counter write fails, a retry can resume with the same count.
  if (cancellation.seatCounterStatus !== 'completed') {
    if (!cancellation.seatsReleasedCount) {
      const releasedSeatsResult = await Seat.updateMany(
        {
          tripId: trip._id,
          seatNumber: { $in: cancellation.seatsCancelled },
          status: 'booked',
          bookingId: booking._id,
        },
        {
          status: 'available',
          bookingId: null,
          passenger: null,
          lockedBy: null,
          lockedAt: null,
          lockExpiresAt: null,
          lockToken: null,
        }
      );
      cancellation.seatsReleasedCount = releasedSeatsResult.modifiedCount ?? releasedSeatsResult.nModified ?? 0;
      if (cancellation.seatsReleasedCount === 0) {
        cancellation.seatsReleasedCount = await Seat.countDocuments({
          tripId: trip._id,
          seatNumber: { $in: cancellation.seatsCancelled },
          status: 'available',
          bookingId: null,
        });
      }
      await cancellation.save();
    }

    if (cancellation.seatsReleasedCount > 0) {
      const tripUpdate = await Trip.updateOne(
        {
          _id: trip._id,
          seatReleaseCancellationIds: { $ne: cancellation._id },
          availableSeats: { $lte: trip.totalSeats - cancellation.seatsReleasedCount },
        },
        {
          $inc: { availableSeats: cancellation.seatsReleasedCount },
          $addToSet: { seatReleaseCancellationIds: cancellation._id },
        }
      );
      if ((tripUpdate.modifiedCount ?? tripUpdate.nModified ?? 0) !== 1) {
        const existingAdjustment = await Trip.findOne({
          _id: trip._id,
          seatReleaseCancellationIds: cancellation._id,
        }).select('_id');
        if (!existingAdjustment) {
          return next(new AppError('Seats were released, but trip availability needs reconciliation. Retry cancellation or contact support.', 503));
        }
      }
    }
    cancellation.seatCounterStatus = 'completed';
    await cancellation.save();
  }

  booking.bookingStatus = 'cancelled';
  if (cancellation.refundAmount > 0) {
    booking.paymentStatus = cancellation.refundAmount >= booking.totalAmount ? 'refunded' : 'partially_refunded';
  }
  booking.cancellation = {
    isCancelled: true,
    cancelledAt: booking.cancellation?.cancelledAt || new Date(),
    cancellationReason: cancellation.reason,
    refundAmount: cancellation.refundAmount,
    cancellationCharge: cancellation.cancellationCharge,
    refundStatus: cancellation.refundAmount > 0 ? 'processed' : 'none',
  };
  await booking.save();

  cancellation.processingStatus = 'completed';
  cancellation.refundStatus = 'processed';
  await cancellation.save();

  // Record immutable audit actions only once, after the cancellation is consistent.
  await logAuditAction({
    req,
    action: 'BOOKING_CANCEL',
    entityType: 'Booking',
    entityId: booking._id,
    details: {
      pnr: booking.pnr,
      originalAmount: booking.totalAmount,
      seatsReleased: seatNumbersToRelease,
      refundAmount: cancellation.refundAmount,
      cancellationCharge: cancellation.cancellationCharge,
      refundReference: cancellation.refundTransactionId,
      ruleApplied: cancellation.policyDetails.ruleApplied,
    },
  });

  if (cancellation.refundAmount > 0) {
    await logAuditAction({
      req,
      action: 'REFUND_PROCESSED',
      entityType: 'Cancellation',
      entityId: cancellation._id,
      details: {
        refundTransactionId: cancellation.refundTransactionId,
        amount: cancellation.refundAmount,
        pnr: booking.pnr,
        originalAmount: booking.totalAmount,
        cancellationCharge: cancellation.cancellationCharge,
        refundReference: cancellation.refundTransactionId,
      },
    });
  }

  const foodOrderSync = await syncFoodOrdersForBookingCancellation({ booking, cancellation, req });
  const hasSyncFailure = ['failed', 'partial_failure'].includes(foodOrderSync.status);

  sendSuccess(
    res,
    200,
    hasSyncFailure
      ? 'Booking cancelled and seats released, but food order synchronization had failures and needs retry.'
      : 'Booking cancelled and seats released successfully.',
    {
      cancellation,
      booking,
      foodOrderSync,
    }
  );
});

/**
 * @desc    Get user's cancellation & refund history
 * @route   GET /api/cancellations/my-cancellations
 * @access  Private
 */
const getMyCancellations = asyncHandler(async (req, res) => {
  let query = { userId: req.user._id };
  if (req.user.role === 'operator') {
    const pairs = await getOperatorTripPairs(req.operatorCompanyId);
    const bookings = await Booking.find(getOperatorBookingFilter(pairs)).select('_id');
    query = { bookingId: { $in: bookings.map((booking) => booking._id) } };
  }

  const cancellations = await Cancellation.find(query)
    .populate('operatorId', 'name')
    .populate('tripId', 'departureDate departureTime')
    .sort({ cancellationDate: -1 });

  sendSuccess(res, 200, 'Cancellation history retrieved.', {
    count: cancellations.length,
    cancellations,
  });
});

module.exports = {
  estimateRefund,
  cancelBooking,
  getMyCancellations,
  evaluateCancellationPolicy,
  simulateRefund,
  applyRefundToPayment,
};
