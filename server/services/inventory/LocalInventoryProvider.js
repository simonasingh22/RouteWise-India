const crypto = require('crypto');
const mongoose = require('mongoose');
const Trip = require('../../modules/trips/Trip.model');
const Route = require('../../modules/routes/Route.model');
const Bus = require('../../modules/buses/Bus.model');
const Seat = require('../../modules/seats/Seat.model');
const { AppError } = require('../../utils/helpers');
const { getUTCDayRange } = require('../../utils/dateTime');
const {
  parsePagination,
  literalRegex,
  parseOptionalNumber,
} = require('../../utils/queryValidation');
const {
  getActiveOperatorCompanyId,
  assertOperatorOwnsTrip,
  getOperatorTripPairs,
  applyOperatorTripScope,
} = require('../../utils/operatorAuthorization');
const {
  normalizeSeatNumbers,
  claimSeatForBooking,
  releaseBookingSeatClaims,
} = require('../../utils/seatIntegrity');
const {
  PROVIDER_IDS,
  BaseInventoryProvider,
} = require('./InventoryProvider');

const TIME_SLICE_PATTERNS = {
  early: /^0[0-5]:/,
  morning: /^(0[6-9]|1[01]):/,
  afternoon: /^1[2-7]:/,
  night: /^(1[89]|2[0-3]):/,
};

const parseMultiQueryValues = (value, field) => {
  if (value === undefined) return [];
  const rawList = Array.isArray(value) ? value : [value];
  const parsed = [];
  for (const item of rawList) {
    if (typeof item !== 'string') {
      throw new AppError(`${field} must be a string.`, 400);
    }
    for (const part of item.split(',')) {
      const trimmed = part.trim();
      if (trimmed) parsed.push(trimmed);
    }
  }
  return [...new Set(parsed)];
};

const toPublicSeat = (seat) => ({
  _id: seat._id,
  tripId: seat.tripId,
  busId: seat.busId,
  seatNumber: seat.seatNumber,
  deck: seat.deck,
  seatType: seat.seatType,
  row: seat.row,
  column: seat.column,
  fare: seat.fare,
  status: seat.status,
  isLadiesOnly: seat.isLadiesOnly,
});

const acquireSeatLocks = async ({ tripId, seatNumbers, userId, now = new Date(), lockDurationMs = 10 * 60 * 1000 }) => {
  const lockExpiresAt = new Date(now.getTime() + lockDurationMs);
  const lockToken = crypto.randomUUID();
  const successfullyLocked = [];
  const newlyLocked = [];

  try {
    for (const seatNum of seatNumbers) {
      const lockedDoc = await Seat.findOneAndUpdate(
        {
          tripId,
          seatNumber: seatNum,
          $or: [
            { status: 'available' },
            { status: 'locked', lockExpiresAt: { $lte: now } },
          ],
        },
        {
          $set: {
            status: 'locked',
            lockedBy: userId,
            lockedAt: now,
            lockExpiresAt,
            lockToken,
          },
        },
        { new: true }
      );

      if (lockedDoc) {
        newlyLocked.push(seatNum);
        successfullyLocked.push(seatNum);
        continue;
      }

      const renewedLock = await Seat.findOneAndUpdate(
        {
          tripId,
          seatNumber: seatNum,
          status: 'locked',
          lockedBy: userId,
          lockExpiresAt: { $gt: now },
        },
        { $set: { lockExpiresAt, lockToken } },
        { new: true }
      );

      if (!renewedLock) {
        if (newlyLocked.length) {
          await Seat.updateMany(
            {
              tripId,
              seatNumber: { $in: newlyLocked },
              status: 'locked',
              lockedBy: userId,
              lockToken,
            },
            { $set: { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null } }
          );
        }
        throw new AppError(
          `Seat ${seatNum} was just selected by another passenger. Please choose an available seat.`,
          409
        );
      }
      successfullyLocked.push(seatNum);
    }
  } catch (error) {
    if (!(error instanceof AppError) && newlyLocked.length) {
      await Seat.updateMany(
        {
          tripId,
          seatNumber: { $in: newlyLocked },
          status: 'locked',
          lockedBy: userId,
          lockToken,
        },
        { $set: { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null } }
      );
    }
    throw error;
  }

  return { successfullyLocked, newlyLocked, lockExpiresAt, lockToken };
};

class LocalInventoryProvider extends BaseInventoryProvider {
  constructor() {
    super(PROVIDER_IDS.LOCAL);
  }

  getCapabilities() {
    return {
      configured: true,
      searchTrips: true,
      getTripDetails: true,
      getSeatLayout: true,
      lockSeats: true,
      releaseSeats: true,
      reserveBookedSeats: true,
      manageInventory: true,
    };
  }

  async searchTrips(criteria = {}, context = {}) {
    const {
      sourceCity,
      destinationCity,
      departureDate,
      busType,
      operatorId,
      operatorIds,
      minFare,
      maxFare,
      minSeats,
      timeSlice,
      sortBy,
    } = criteria;
    const { page, limit, skip } = parsePagination(criteria, { defaultLimit: 20 });

    const tripQuery = {
      status: { $in: ['scheduled', 'boarding'] },
    };

    if (sourceCity || destinationCity) {
      const routeQuery = { isActive: true };
      if (sourceCity) {
        const sourceCityRegex = literalRegex(sourceCity, { field: 'sourceCity', maxLength: 80, exact: true });
        if (sourceCityRegex) routeQuery.sourceCity = sourceCityRegex;
      }
      if (destinationCity) {
        const destinationCityRegex = literalRegex(destinationCity, { field: 'destinationCity', maxLength: 80, exact: true });
        if (destinationCityRegex) routeQuery.destinationCity = destinationCityRegex;
      }

      const matchingRoutes = await Route.find(routeQuery).select('_id');
      const routeIds = matchingRoutes.map((r) => r._id);
      tripQuery.routeId = { $in: routeIds };
    }

    if (departureDate) {
      if (typeof departureDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(departureDate)) {
        throw new AppError('departureDate must use YYYY-MM-DD format.', 400);
      }
      const dayRange = getUTCDayRange(departureDate);
      if (!dayRange) {
        throw new AppError('departureDate must be a valid calendar date.', 400);
      }
      tripQuery.departureDate = { $gte: dayRange.start, $lte: dayRange.end };
    }

    const requestedOperatorIds = parseMultiQueryValues(operatorIds ?? operatorId, 'operatorId');
    if (requestedOperatorIds.length > 0) {
      for (const id of requestedOperatorIds) {
        if (!mongoose.isValidObjectId(id)) {
          throw new AppError('operatorId must be a valid identifier.', 400);
        }
      }
      tripQuery.operatorId = requestedOperatorIds.length === 1
        ? requestedOperatorIds[0]
        : { $in: requestedOperatorIds };
    }

    const requestedBusTypes = parseMultiQueryValues(busType, 'busType');
    if (requestedBusTypes.length > 0) {
      const allowedBusTypes = Bus.schema.path('busType').enumValues;
      for (const type of requestedBusTypes) {
        if (!allowedBusTypes.includes(type)) {
          throw new AppError('busType is not supported.', 400);
        }
      }
      const matchingBuses = await Bus.find({
        busType: requestedBusTypes.length === 1 ? requestedBusTypes[0] : { $in: requestedBusTypes },
        status: 'active',
      }).select('_id');
      const busIds = matchingBuses.map((b) => b._id);
      tripQuery.busId = { $in: busIds };
    }

    const parsedMinFare = parseOptionalNumber(minFare, { field: 'minFare' });
    const parsedMaxFare = parseOptionalNumber(maxFare, { field: 'maxFare' });
    if (parsedMinFare !== undefined && parsedMaxFare !== undefined && parsedMinFare > parsedMaxFare) {
      throw new AppError('minFare cannot be greater than maxFare.', 400);
    }
    if (parsedMinFare !== undefined || parsedMaxFare !== undefined) {
      const fareBounds = {};
      if (parsedMinFare !== undefined) fareBounds.$gte = parsedMinFare;
      if (parsedMaxFare !== undefined) fareBounds.$lte = parsedMaxFare;
      tripQuery.$and = [
        ...(tripQuery.$and || []),
        {
          $or: [
            { 'fares.seater': { $gt: 0, ...fareBounds } },
            { 'fares.seater': 0, 'fares.sleeper': fareBounds },
          ],
        },
      ];
    }

    const parsedMinSeats = parseOptionalNumber(minSeats, { field: 'minSeats', min: 1, max: 60 });
    if (parsedMinSeats !== undefined) {
      tripQuery.availableSeats = { $gte: parsedMinSeats };
    }

    const requestedTimeSlices = parseMultiQueryValues(timeSlice, 'timeSlice');
    if (requestedTimeSlices.length > 0) {
      const sliceConditions = requestedTimeSlices.map((slice) => {
        const pattern = TIME_SLICE_PATTERNS[slice];
        if (!pattern) {
          throw new AppError('timeSlice is not supported.', 400);
        }
        return { departureTime: pattern };
      });
      tripQuery.$and = [
        ...(tripQuery.$and || []),
        { $or: sliceConditions },
      ];
    }

    if (context.user?.role === 'operator') {
      const operatorCompanyId = await getActiveOperatorCompanyId(context.user);
      const pairs = await getOperatorTripPairs(operatorCompanyId);
      tripQuery.operatorId = operatorCompanyId;
      applyOperatorTripScope(tripQuery, pairs.map((pair) => pair.tripId));
      delete tripQuery.status;
    }

    const populatedSorts = new Set(['duration_asc', 'duration_desc', 'rating']);
    let sortOption = { departureDate: 1, departureTime: 1 };
    if (sortBy === 'price_asc') {
      sortOption = { 'fares.seater': 1, departureDate: 1, departureTime: 1 };
    } else if (sortBy === 'price_desc') {
      sortOption = { 'fares.seater': -1, departureDate: 1, departureTime: 1 };
    } else if (sortBy === 'departure_desc') {
      sortOption = { departureDate: -1, departureTime: -1 };
    } else if (sortBy !== undefined && sortBy !== 'departure_asc' && !populatedSorts.has(sortBy)) {
      throw new AppError('sortBy is not supported.', 400);
    }

    let trips;
    let total;

    if (populatedSorts.has(sortBy)) {
      const allMatchingTrips = await Trip.find(tripQuery)
        .populate('routeId', 'sourceCity sourceState destinationCity destinationState estimatedDurationMinutes distanceKm')
        .populate('busId', 'name busNumber busType amenities totalSeats layoutType deckType')
        .populate('operatorId', 'name rating totalRatings logo cancellationPolicy')
        .sort({ departureDate: 1, departureTime: 1 });

      allMatchingTrips.sort((a, b) => {
        if (sortBy === 'duration_asc') {
          return (a.routeId?.estimatedDurationMinutes ?? Number.MAX_SAFE_INTEGER) -
            (b.routeId?.estimatedDurationMinutes ?? Number.MAX_SAFE_INTEGER);
        }
        if (sortBy === 'duration_desc') {
          return (b.routeId?.estimatedDurationMinutes ?? -1) -
            (a.routeId?.estimatedDurationMinutes ?? -1);
        }
        return (b.operatorId?.rating ?? 0) - (a.operatorId?.rating ?? 0);
      });

      total = allMatchingTrips.length;
      trips = allMatchingTrips.slice(skip, skip + limit);
    } else {
      [trips, total] = await Promise.all([
        Trip.find(tripQuery)
          .populate('routeId', 'sourceCity sourceState destinationCity destinationState estimatedDurationMinutes distanceKm')
          .populate('busId', 'name busNumber busType amenities totalSeats layoutType deckType')
          .populate('operatorId', 'name rating totalRatings logo cancellationPolicy')
          .sort(sortOption)
          .skip(skip)
          .limit(limit),
        Trip.countDocuments(tripQuery),
      ]);
    }

    return {
      trips,
      pagination: {
        total,
        page,
        limit,
        pages: Math.ceil(total / limit),
      },
    };
  }

  async getTripDetails(tripId) {
    if (!mongoose.isValidObjectId(tripId)) {
      throw new AppError('Invalid trip identifier.', 400);
    }

    const trip = await Trip.findById(tripId)
      .populate('routeId', 'sourceCity sourceState destinationCity destinationState stops distanceKm estimatedDurationMinutes')
      .populate('busId', 'name busNumber busType amenities totalSeats layoutType deckType')
      .populate('operatorId', 'name rating totalRatings logo cancellationPolicy');

    if (!trip) {
      throw new AppError('Trip not found.', 404);
    }

    return { trip };
  }

  async getSeatLayout(tripId) {
    if (!mongoose.isValidObjectId(tripId)) {
      throw new AppError('Invalid trip identifier.', 400);
    }

    const trip = await Trip.findById(tripId);
    if (!trip) {
      throw new AppError('Trip not found.', 404);
    }

    const now = new Date();
    await Seat.updateMany(
      { tripId, status: 'locked', lockExpiresAt: { $lte: now } },
      { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null }
    );

    const seats = await Seat.find({ tripId }).sort({ deck: 1, row: 1, column: 1 });
    const availableCount = seats.filter((s) => s.status === 'available').length;
    const lockedCount = seats.filter((s) => s.status === 'locked').length;
    const bookedCount = seats.filter((s) => s.status === 'booked').length;

    return {
      tripId,
      total: seats.length,
      counts: {
        available: availableCount,
        locked: lockedCount,
        booked: bookedCount,
      },
      seats: seats.map(toPublicSeat),
    };
  }

  async lockSeats({
    tripId,
    seatNumbers,
    userId,
    userRole,
    operatorCompanyId,
    now = new Date(),
    lockDurationMs = 10 * 60 * 1000,
    verifyTripOpenAfterLock = false,
    trip: preloadedTrip = null,
  }) {
    if (!tripId || typeof tripId !== 'string' || !tripId.trim()) {
      throw new AppError('Please provide tripId and an array of seatNumbers to lock.', 400);
    }
    const normalizedSeats = normalizeSeatNumbers(seatNumbers);

    const trip = preloadedTrip || await Trip.findById(tripId);
    if (!trip || trip.status !== 'scheduled') {
      throw new AppError('Trip is no longer accepting new bookings.', 400);
    }

    if (userRole === 'operator') {
      await assertOperatorOwnsTrip(operatorCompanyId, trip);
    }

    const lockResult = await acquireSeatLocks({
      tripId,
      seatNumbers: normalizedSeats,
      userId,
      now,
      lockDurationMs,
    });

    if (verifyTripOpenAfterLock) {
      const stillOpenTrip = await Trip.findOne({ _id: tripId, status: 'scheduled' }).select('_id');
      if (!stillOpenTrip) {
        await Seat.updateMany(
          {
            tripId,
            seatNumber: { $in: lockResult.successfullyLocked },
            status: 'locked',
            lockedBy: userId,
            lockToken: lockResult.lockToken,
          },
          { $set: { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null } }
        );
        throw new AppError('Trip is no longer accepting new bookings.', 409);
      }
    }

    return {
      tripId,
      lockedSeats: lockResult.successfullyLocked,
      newlyLocked: lockResult.newlyLocked,
      lockExpiresAt: lockResult.lockExpiresAt,
      lockToken: lockResult.lockToken,
    };
  }

  async releaseSeats({ tripId, seatNumbers, userId, userRole, operatorCompanyId }) {
    if (!tripId || typeof tripId !== 'string' || !tripId.trim()) {
      throw new AppError('Please provide tripId and seatNumbers.', 400);
    }
    const normalizedSeats = normalizeSeatNumbers(seatNumbers);

    if (userRole === 'operator') {
      const trip = await Trip.findById(tripId);
      if (!trip) throw new AppError('Trip not found.', 404);
      await assertOperatorOwnsTrip(operatorCompanyId, trip);
    }

    const query = {
      tripId,
      seatNumber: { $in: normalizedSeats },
      status: 'locked',
    };
    if (userRole !== 'admin') {
      query.lockedBy = userId;
    }

    const releaseResult = await Seat.updateMany(query, {
      status: 'available',
      lockedBy: null,
      lockedAt: null,
      lockExpiresAt: null,
      lockToken: null,
    });
    const releasedCount = releaseResult?.modifiedCount ?? releaseResult?.nModified ?? 0;

    return {
      tripId,
      releasedSeats: normalizedSeats,
      releasedCount,
    };
  }

  async releaseLockBatch({ tripId, seatNumbers, userId, lockToken }) {
    if (!Array.isArray(seatNumbers) || seatNumbers.length === 0) {
      return { modifiedCount: 0 };
    }
    return Seat.updateMany(
      {
        tripId,
        seatNumber: { $in: seatNumbers },
        status: 'locked',
        lockedBy: userId,
        lockToken,
      },
      { $set: { status: 'available', lockedBy: null, lockedAt: null, lockExpiresAt: null, lockToken: null } }
    );
  }

  async reserveBookedSeats({ tripId, passengers, totalSeats, userId, bookingId, pnr, now = new Date() }) {
    const claimedSeats = [];
    let tripCounterUpdated = false;

    try {
      const trip = await Trip.findById(tripId);
      if (!trip || trip.status !== 'scheduled') {
        throw new AppError('This trip is no longer open for new bookings.', 409);
      }

      for (const passenger of passengers) {
        const claimed = await claimSeatForBooking({
          Seat,
          tripId,
          seatNumber: passenger.seatNumber,
          userId,
          bookingId,
          passenger: { name: passenger.name, age: passenger.age, gender: passenger.gender },
          now,
        });
        if (!claimed) {
          throw new AppError(
            `Seat ${passenger.seatNumber} is no longer available. Your payment (${pnr}) has been recorded for refund reconciliation.`,
            409
          );
        }
        claimedSeats.push(passenger.seatNumber);
      }

      const updatedTrip = await Trip.findOneAndUpdate(
        { _id: tripId, status: 'scheduled', availableSeats: { $gte: totalSeats } },
        { $inc: { availableSeats: -totalSeats } },
        { new: true }
      );
      if (!updatedTrip) {
        throw new AppError(
          `Trip availability changed. Your payment (${pnr}) has been recorded for refund reconciliation.`,
          409
        );
      }
      tripCounterUpdated = true;

      return { claimedSeats, tripCounterUpdated };
    } catch (error) {
      await Promise.allSettled([
        releaseBookingSeatClaims({
          Seat,
          tripId,
          bookingId,
          seatNumbers: claimedSeats,
        }),
        ...(tripCounterUpdated
          ? [Trip.updateOne({ _id: tripId }, { $inc: { availableSeats: totalSeats } })]
          : []),
      ]);
      throw error;
    }
  }

  async releaseBookedSeats({ tripId, bookingId, seatNumbers, seatCount }) {
    await releaseBookingSeatClaims({
      Seat,
      tripId,
      bookingId,
      seatNumbers,
    });
    if (seatCount > 0) {
      await Trip.updateOne({ _id: tripId }, { $inc: { availableSeats: seatCount } });
    }
  }
}

module.exports = {
  LocalInventoryProvider,
  acquireSeatLocks,
  toPublicSeat,
};
