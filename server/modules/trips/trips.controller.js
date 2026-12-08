const mongoose = require('mongoose');
const Trip = require('./Trip.model');
const Route = require('../routes/Route.model');
const Bus = require('../buses/Bus.model');
const Seat = require('../seats/Seat.model');
const Booking = require('../bookings/Booking.model');
const FoodStop = require('../food/FoodStop.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const {
  parseCalendarDateUTC,
  combineDepartureDateTime,
  isValidTimeString,
} = require('../../utils/dateTime');
const {
  assertOperatorOwnsTrip,
} = require('../../utils/operatorAuthorization');
const { getInventoryProvider } = require('../../services/inventory/InventoryRegistry');
const { syncFoodOrdersForTripCancellation } = require('../food/foodOrderSync.service');

const ALLOWED_TRIP_TRANSITIONS = {
  scheduled: ['boarding', 'in-transit', 'cancelled'],
  boarding: ['in-transit', 'cancelled'],
  'in-transit': ['completed'],
  completed: [],
  cancelled: [],
};

/**
 * @desc    Search and filter trips (Public Passenger Journey)
 * @route   GET /api/trips
 * @access  Public
 */
const searchTrips = asyncHandler(async (req, res) => {
  const provider = getInventoryProvider(req.query?.provider);
  const result = await provider.searchTrips(req.query, { user: req.user });
  sendSuccess(res, 200, 'Trips retrieved successfully.', result);
});

/**
 * @desc    Get trip details by ID
 * @route   GET /api/trips/:id
 * @access  Public
 */
const getTripById = asyncHandler(async (req, res) => {
  const provider = getInventoryProvider(req.query?.provider);
  const result = await provider.getTripDetails(req.params.id, { user: req.user });
  sendSuccess(res, 200, 'Trip details retrieved.', result);
});

/**
 * @desc    Schedule a new trip and instantiate its seat inventory
 * @route   POST /api/trips
 * @access  Private (Admin or Operator)
 */
const createTrip = asyncHandler(async (req, res, next) => {
  let {
    busId,
    routeId,
    operatorId,
    departureDate,
    departureTime,
    arrivalDate,
    arrivalTime,
    fares,
    boardingPoints,
    droppingPoints,
  } = req.body;

  if (!busId || !routeId || !departureDate || !departureTime || !arrivalDate || !arrivalTime || !fares) {
    return next(
      new AppError(
        'Please provide busId, routeId, departureDate, departureTime, arrivalDate, arrivalTime, and fares.',
        400
      )
    );
  }

  if (!isValidTimeString(departureTime) || !isValidTimeString(arrivalTime)) {
    return next(new AppError('departureTime and arrivalTime must use 24-hour HH:mm format.', 400));
  }

  const parsedDepDate = parseCalendarDateUTC(departureDate);
  const parsedArrDate = parseCalendarDateUTC(arrivalDate);
  if (!parsedDepDate || !parsedArrDate) {
    return next(new AppError('Please provide valid departureDate and arrivalDate values.', 400));
  }

  const depMoment = combineDepartureDateTime(parsedDepDate, departureTime);
  const arrMoment = combineDepartureDateTime(parsedArrDate, arrivalTime);
  if (depMoment.getTime() <= Date.now()) {
    return next(new AppError('Departure date and time must be in the future.', 400));
  }
  if (arrMoment.getTime() <= depMoment.getTime()) {
    return next(new AppError('Arrival date and time must be after departure.', 400));
  }

  const seaterFare = Number(fares.seater);
  const sleeperFare = Number(fares.sleeper ?? 0);
  if (!Number.isFinite(seaterFare) || seaterFare < 0 || !Number.isFinite(sleeperFare) || sleeperFare < 0) {
    return next(new AppError('Trip fares must be non-negative numbers.', 400));
  }

  // Operator isolation
  if (req.user.role === 'operator') {
    if (!req.user.operatorId) {
      return next(new AppError('Your account is not linked to an active operator.', 400));
    }
    operatorId = req.operatorCompanyId;
  } else if (!operatorId) {
    return next(new AppError('Please specify operatorId.', 400));
  }

  // Verify bus exists and belongs to operator
  const bus = await Bus.findOne({ _id: busId, operatorId, status: 'active' });
  if (!bus) {
    return next(new AppError('Selected bus is invalid, inactive, or does not belong to this operator.', 400));
  }

  // Verify bus does not have an overlapping active trip
  const existingBusTrips = await Trip.find({
    busId: bus._id,
    status: { $in: ['scheduled', 'boarding', 'in-transit'] },
  }).select('departureDate departureTime arrivalDate arrivalTime tripCode');
  const overlappingTrip = existingBusTrips.find((existing) => {
    const existingDep = combineDepartureDateTime(existing.departureDate, existing.departureTime);
    const existingArr = combineDepartureDateTime(existing.arrivalDate, existing.arrivalTime);
    return depMoment < existingArr && arrMoment > existingDep;
  });
  if (overlappingTrip) {
    return next(
      new AppError(
        `Bus is already assigned to overlapping trip ${overlappingTrip.tripCode}.`,
        409
      )
    );
  }

  // Verify route exists
  const route = await Route.findOne({ _id: routeId, isActive: true });
  if (!route) {
    return next(new AppError('Selected route does not exist or is inactive.', 400));
  }

  // Derive boarding & dropping points from route stops if not provided
  if (!boardingPoints || boardingPoints.length === 0) {
    boardingPoints = route.stops
      .filter((s) => s.stopType === 'boarding' || s.stopType === 'both')
      .map((s) => ({
        pointName: s.stopName,
        landmark: s.landmark || '',
        time: departureTime,
      }));
  }

  if (!droppingPoints || droppingPoints.length === 0) {
    droppingPoints = route.stops
      .filter((s) => s.stopType === 'dropping' || s.stopType === 'both')
      .map((s) => ({
        pointName: s.stopName,
        landmark: s.landmark || '',
        time: arrivalTime,
      }));
  }

  // Create Trip Document
  const trip = await Trip.create({
    busId: bus._id,
    operatorId,
    routeId: route._id,
    departureDate: parsedDepDate,
    departureTime: departureTime.trim(),
    arrivalDate: parsedArrDate,
    arrivalTime: arrivalTime.trim(),
    fares: {
      seater: seaterFare,
      sleeper: sleeperFare,
    },
    boardingPoints,
    droppingPoints,
    totalSeats: bus.totalSeats,
    availableSeats: bus.totalSeats,
    status: 'scheduled',
  });

  // ─── INSTANTIATE SEAT INVENTORY FOR THIS TRIP ───
  const seatDocs = bus.seatTemplate.map((tmpl) => {
    const isSleeper = tmpl.seatType === 'sleeper';
    const baseFare = isSleeper ? (sleeperFare || seaterFare) : seaterFare;
    const finalFare = Math.max(0, baseFare + (tmpl.basePriceOffset || 0));

    return {
      tripId: trip._id,
      busId: bus._id,
      seatNumber: tmpl.seatNumber,
      deck: tmpl.deck || 'lower',
      seatType: tmpl.seatType || 'seater',
      row: tmpl.row,
      column: tmpl.column,
      fare: finalFare,
      status: 'available',
      isLadiesOnly: tmpl.isLadiesOnly || false,
    };
  });

  try {
    await Seat.insertMany(seatDocs);
  } catch (error) {
    await Trip.deleteOne({ _id: trip._id });
    throw error;
  }

  await logAuditAction({
    req,
    action: 'TRIP_CREATE',
    entityType: 'Trip',
    entityId: trip._id,
    details: {
      tripCode: trip.tripCode,
      seatsInitialized: seatDocs.length,
      route: `${route.sourceCity} -> ${route.destinationCity}`,
    },
  });

  sendSuccess(res, 201, 'Trip scheduled and seat inventory initialized successfully.', { trip });
});

/**
 * @desc    Update trip status (scheduled -> boarding -> in-transit -> completed / cancelled)
 * @route   PATCH /api/trips/:id/status
 * @access  Private (Admin or Operator)
 */
const updateTripStatus = asyncHandler(async (req, res, next) => {
  const { status } = req.body;
  const validStatuses = ['scheduled', 'boarding', 'in-transit', 'completed', 'cancelled'];

  if (!status || !validStatuses.includes(status)) {
    return next(new AppError(`Status must be one of: ${validStatuses.join(', ')}`, 400));
  }

  const trip = await Trip.findById(req.params.id);
  if (!trip) {
    return next(new AppError('Trip not found.', 404));
  }

  if (req.user.role === 'operator') {
    try {
      await assertOperatorOwnsTrip(req.operatorCompanyId, trip);
    } catch (error) {
      return next(error);
    }
  }

  const wasAlreadyCancelled = trip.status === 'cancelled';

  if (trip.status !== status) {
    const allowedNext = ALLOWED_TRIP_TRANSITIONS[trip.status] || [];
    if (!allowedNext.includes(status)) {
      return next(
        new AppError(`Cannot transition trip status from '${trip.status}' to '${status}'.`, 409)
      );
    }
  }

  if (status === 'cancelled' && wasAlreadyCancelled) {
    const foodOrderSync = await syncFoodOrdersForTripCancellation({
      trip,
      req,
      reason: req.body?.reason,
    });
    const hasSyncFailure = ['failed', 'partial_failure'].includes(foodOrderSync.status);
    return sendSuccess(
      res,
      200,
      hasSyncFailure
        ? 'Trip cancellation already processed, but linked food order synchronization had failures and needs retry.'
        : 'Trip cancellation already processed.',
      { trip, foodOrderSync, duplicate: true }
    );
  }

  if (status === 'cancelled' && !wasAlreadyCancelled) {
    const confirmedBookingsCount = await Booking.countDocuments({
      tripId: trip._id,
      bookingStatus: 'confirmed',
    });
    if (confirmedBookingsCount > 0) {
      return next(
        new AppError(
          `Cannot cancel trip while ${confirmedBookingsCount} confirmed booking(s) remain active. Cancel those bookings first.`,
          409
        )
      );
    }
    await Seat.updateMany(
      { tripId: trip._id, status: 'locked' },
      { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null }
    );
  }

  trip.status = status;
  await trip.save();

  await logAuditAction({
    req,
    action: status === 'cancelled' ? 'TRIP_CANCEL' : 'TRIP_UPDATE',
    entityType: 'Trip',
    entityId: trip._id,
    details: { status },
  });

  if (status === 'cancelled') {
    const foodOrderSync = await syncFoodOrdersForTripCancellation({
      trip,
      req,
      reason: req.body?.reason,
    });
    const hasSyncFailure = ['failed', 'partial_failure'].includes(foodOrderSync.status);
    return sendSuccess(
      res,
      200,
      hasSyncFailure
        ? 'Trip cancelled, but linked food order synchronization had failures and needs retry.'
        : 'Trip status updated to cancelled.',
      { trip, foodOrderSync }
    );
  }

  sendSuccess(res, 200, `Trip status updated to ${status}.`, { trip });
});

/**
 * @desc    Cancel trip
 * @route   DELETE /api/trips/:id
 * @access  Private (Admin or Operator)
 */
const cancelTrip = asyncHandler(async (req, res, next) => {
  const trip = await Trip.findById(req.params.id);
  if (!trip) {
    return next(new AppError('Trip not found.', 404));
  }

  if (req.user.role === 'operator') {
    try {
      await assertOperatorOwnsTrip(req.operatorCompanyId, trip);
    } catch (error) {
      return next(error);
    }
  }

  if (trip.status === 'completed') {
    return next(new AppError('Completed trips cannot be cancelled.', 409));
  }

  const wasAlreadyCancelled = trip.status === 'cancelled';

  if (!wasAlreadyCancelled) {
    const confirmedBookingsCount = await Booking.countDocuments({
      tripId: trip._id,
      bookingStatus: 'confirmed',
    });
    if (confirmedBookingsCount > 0) {
      return next(
        new AppError(
          `Cannot cancel trip while ${confirmedBookingsCount} confirmed booking(s) remain active. Cancel those bookings first.`,
          409
        )
      );
    }

    trip.status = 'cancelled';
    await trip.save();

    // Release any temporary locked seats
    await Seat.updateMany(
      { tripId: trip._id, status: 'locked' },
      { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null }
    );

    await logAuditAction({
      req,
      action: 'TRIP_CANCEL',
      entityType: 'Trip',
      entityId: trip._id,
      details: { reason: req.body?.reason || 'Operator cancelled trip' },
    });
  }

  const foodOrderSync = await syncFoodOrdersForTripCancellation({
    trip,
    req,
    reason: req.body?.reason,
  });
  const hasSyncFailure = ['failed', 'partial_failure'].includes(foodOrderSync.status);

  sendSuccess(
    res,
    200,
    hasSyncFailure
      ? wasAlreadyCancelled
        ? 'Trip cancellation already processed, but linked food order synchronization had failures and needs retry.'
        : 'Trip cancelled, but linked food order synchronization had failures and needs retry.'
      : wasAlreadyCancelled
        ? 'Trip cancellation already processed.'
        : 'Trip cancelled successfully.',
    {
      trip,
      foodOrderSync,
      ...(wasAlreadyCancelled ? { duplicate: true } : {}),
    }
  );
});

/**
 * @desc    Configure explicit per-trip opt-in for stop food pre-ordering
 * @route   PATCH /api/trips/:id/food-preorder
 * @access  Private (Admin or Owning Operator)
 */
const configureTripFoodPreorder = asyncHandler(async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return next(new AppError('Invalid trip identifier.', 400));
  }

  const trip = await Trip.findById(req.params.id);
  if (!trip) {
    return next(new AppError('Trip not found.', 404));
  }

  if (req.user.role === 'operator') {
    try {
      await assertOperatorOwnsTrip(req.operatorCompanyId, trip);
    } catch (error) {
      return next(error);
    }
  }

  if (['completed', 'cancelled'].includes(trip.status)) {
    return next(new AppError('Cannot configure food pre-ordering on completed or cancelled trips.', 409));
  }

  const { foodPreorderEnabled, enabledFoodStopIds } = req.body || {};
  if (typeof foodPreorderEnabled !== 'boolean') {
    return next(new AppError('foodPreorderEnabled must be a boolean.', 400));
  }

  let validatedStopIds = [];
  if (enabledFoodStopIds !== undefined) {
    if (!Array.isArray(enabledFoodStopIds)) {
      return next(new AppError('enabledFoodStopIds must be an array of FoodStop identifiers.', 400));
    }
    const uniqueIds = [...new Set(enabledFoodStopIds.map(String))];
    for (const stopId of uniqueIds) {
      if (!mongoose.isValidObjectId(stopId)) {
        return next(new AppError('Each enabledFoodStopIds entry must be a valid identifier.', 400));
      }
    }
    if (uniqueIds.length > 0) {
      const validStops = await FoodStop.find({
        _id: { $in: uniqueIds },
        routeId: trip.routeId,
        isActive: true,
      }).select('_id');
      if (validStops.length !== uniqueIds.length) {
        return next(new AppError('All enabledFoodStopIds must belong to active food stops on this trip route.', 400));
      }
      validatedStopIds = validStops.map((s) => s._id);
    }
  } else if (foodPreorderEnabled) {
    return next(new AppError('Please specify enabledFoodStopIds when enabling food pre-ordering on a trip.', 400));
  }

  if (foodPreorderEnabled && validatedStopIds.length === 0) {
    return next(new AppError('At least one active food stop is required to enable food pre-ordering.', 400));
  }

  trip.foodPreorderEnabled = foodPreorderEnabled;
  trip.enabledFoodStopIds = foodPreorderEnabled ? validatedStopIds : [];
  await trip.save();

  await logAuditAction({
    req,
    action: 'TRIP_FOOD_CONFIG_UPDATE',
    entityType: 'Trip',
    entityId: trip._id,
    details: {
      foodPreorderEnabled: trip.foodPreorderEnabled,
      enabledFoodStopIds: trip.enabledFoodStopIds.map(String),
    },
  });

  sendSuccess(res, 200, 'Trip food pre-order configuration updated.', { trip });
});

module.exports = {
  searchTrips,
  getTripById,
  createTrip,
  updateTripStatus,
  cancelTrip,
  configureTripFoodPreorder,
};
