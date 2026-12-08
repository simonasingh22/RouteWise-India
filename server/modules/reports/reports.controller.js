const mongoose = require('mongoose');
const Trip = require('../trips/Trip.model');
const Booking = require('../bookings/Booking.model');
const Bus = require('../buses/Bus.model');
const Payment = require('../payments/Payment.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const {
  getOperatorTripPairs,
  getOperatorBookingFilter,
  filterOwnedTrips,
  assertOperatorOwnsTrip,
} = require('../../utils/operatorAuthorization');

const settledBookingFilter = {
  bookingStatus: 'confirmed',
  paymentStatus: 'paid',
};

const isSettledBooking = (booking) =>
  booking?.bookingStatus === 'confirmed' && booking?.paymentStatus === 'paid';

const calculateFinancials = (bookings, payments = []) => {
  const paymentByBookingId = new Map(
    payments
      .filter((payment) => payment.bookingId)
      .map((payment) => [payment.bookingId.toString(), payment])
  );
  const grossCustomerSales = bookings.reduce((sum, booking) => sum + (booking.totalAmount || 0), 0);
  const baseFareRevenue = bookings.reduce((sum, booking) => sum + (booking.totalBaseFare || 0), 0);
  const gstCollected = bookings.reduce((sum, booking) => sum + (booking.gstAmount || 0), 0);
  const processedRefunds = payments.reduce(
    (sum, payment) => sum + (payment.refund?.status === 'processed' ? payment.refund.amount || 0 : 0),
    0
  );

  return {
    grossCustomerSales,
    baseFareRevenue,
    gstCollected,
    processedRefunds,
    netSettledReceipts: grossCustomerSales - processedRefunds,
    paymentByBookingId,
  };
};

/**
 * Fetch confirmed+paid bookings that are backed by a captured payment,
 * scoped cleanly without scanning the entire Payment collection.
 */
const getSettledBookings = async (filter = {}) => {
  const candidateQuery = Object.keys(filter).length
    ? { $and: [settledBookingFilter, filter] }
    : settledBookingFilter;

  const candidateBookings = await Booking.find(candidateQuery);
  if (!candidateBookings.length) {
    return { bookings: [], payments: [] };
  }

  const candidateIds = candidateBookings.map((booking) => booking._id);
  const capturedPayments = await Payment.find({
    bookingId: { $in: candidateIds },
    status: 'captured',
  });
  const capturedBookingIds = new Set(capturedPayments.map((payment) => payment.bookingId.toString()));
  const settledBookings = candidateBookings.filter(
    (booking) => isSettledBooking(booking) && capturedBookingIds.has(booking._id.toString())
  );

  return {
    bookings: settledBookings,
    payments: capturedPayments.filter((payment) =>
      settledBookings.some((b) => b._id.toString() === payment.bookingId.toString())
    ),
  };
};

const getScopedCapturedAndRefundedPayments = async (filter = {}) => {
  const bookingQuery = Object.keys(filter).length
    ? { $and: [{ bookingStatus: { $in: ['confirmed', 'cancelled', 'failed'] } }, filter] }
    : { bookingStatus: { $in: ['confirmed', 'cancelled', 'failed'] } };
  const scopedBookings = await Booking.find(bookingQuery).select('_id');
  if (!scopedBookings.length) return [];
  const bookingIds = scopedBookings.map((b) => b._id);
  return Payment.find({
    bookingId: { $in: bookingIds },
    status: { $in: ['captured', 'refunded'] },
  });
};

/**
 * @desc    Get KPI metrics and performance stats (Admin/Operator)
 * @route   GET /api/reports/dashboard-stats
 * @access  Private (Admin or Operator)
 */
const getDashboardStats = asyncHandler(async (req, res) => {
  const query = {};
  const busQuery = { status: 'active' };

  let operatorPairs = null;
  if (req.user.role === 'operator') {
    query.operatorId = req.operatorCompanyId;
    busQuery.operatorId = req.operatorCompanyId;
    operatorPairs = await getOperatorTripPairs(req.operatorCompanyId);
  }

  const bookingFilter = req.user.role === 'operator'
    ? getOperatorBookingFilter(operatorPairs)
    : {};

  const [{ bookings: confirmedBookings, payments: confirmedPayments }, scopedPayments] = await Promise.all([
    getSettledBookings(bookingFilter),
    getScopedCapturedAndRefundedPayments(bookingFilter),
  ]);

  const financials = calculateFinancials(confirmedBookings, confirmedPayments);
  const totalCapturedReceipts = scopedPayments.reduce((sum, p) => sum + (p.amount || 0), 0);
  const processedRefundsTotal = scopedPayments.reduce(
    (sum, payment) => sum + (payment.refund?.status === 'processed' ? payment.refund.amount || 0 : 0),
    0
  );
  financials.processedRefunds = processedRefundsTotal;
  financials.netSettledReceipts = totalCapturedReceipts - processedRefundsTotal;

  const totalBookings = confirmedBookings.length;

  // 2. Active Trips & Occupancy
  const activeTrips = await Trip.find({ ...query, status: { $in: ['scheduled', 'boarding'] } })
    .populate('routeId', 'sourceCity destinationCity')
    .populate('busId', 'name busNumber');

  const scopedActiveTrips = req.user.role === 'operator'
    ? await filterOwnedTrips(req.operatorCompanyId, activeTrips)
    : activeTrips;
  const totalTripsCount = scopedActiveTrips.length;
  let aggregateTotalSeats = 0;
  let aggregateBookedSeats = 0;
  const activeTripIds = new Set(scopedActiveTrips.map((trip) => trip._id.toString()));
  const settledPassengersByTrip = new Map();
  confirmedBookings.forEach((booking) => {
    if (activeTripIds.has(booking.tripId.toString())) {
      const current = settledPassengersByTrip.get(booking.tripId.toString()) || 0;
      settledPassengersByTrip.set(booking.tripId.toString(), current + booking.passengers.length);
    }
  });

  scopedActiveTrips.forEach((t) => {
    aggregateTotalSeats += t.totalSeats || 0;
    aggregateBookedSeats += settledPassengersByTrip.get(t._id.toString()) || 0;
  });

  const averageOccupancyPercent =
    aggregateTotalSeats > 0
      ? Math.round((aggregateBookedSeats / aggregateTotalSeats) * 100)
      : 0;

  // 3. Active Fleet Count
  const totalBuses = await Bus.countDocuments(busQuery);

  // 4. Recent Bookings
  const recentBookings = await Booking.find({
    _id: { $in: confirmedBookings.map((booking) => booking._id) },
  })
    .populate('tripId', 'departureDate departureTime')
    .populate('routeId', 'sourceCity destinationCity')
    .populate('operatorId', 'name')
    .sort({ createdAt: -1 })
    .limit(5);

  sendSuccess(res, 200, 'Dashboard statistics retrieved.', {
    stats: {
      totalRevenue: financials.grossCustomerSales,
      grossCustomerSales: financials.grossCustomerSales,
      baseFareRevenue: financials.baseFareRevenue,
      gstCollected: financials.gstCollected,
      processedRefunds: financials.processedRefunds,
      netSettledReceipts: financials.netSettledReceipts,
      totalBookings,
      activeTrips: totalTripsCount,
      activeBuses: totalBuses,
      averageOccupancyPercent,
      aggregateTotalSeats,
      aggregateBookedSeats,
    },
    recentBookings,
  });
});

/**
 * @desc    Generate official Passenger Manifest for a trip (Reconciled with confirmed bookings)
 * @route   GET /api/reports/trip-manifest/:tripId
 * @access  Private (Admin or Operator)
 */
const getTripManifest = asyncHandler(async (req, res, next) => {
  const { tripId } = req.params;
  if (!mongoose.isValidObjectId(tripId)) {
    return next(new AppError('Invalid trip identifier.', 400));
  }

  const trip = await Trip.findById(tripId)
    .populate('busId')
    .populate('operatorId')
    .populate('routeId');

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

  // Only paid, captured bookings are financially settled and eligible for the manifest.
  const tripBookingFilter = req.user.role === 'operator'
    ? getOperatorBookingFilter([{
      tripId: trip._id,
      busId: trip.busId?._id || trip.busId,
      operatorId: req.operatorCompanyId,
    }])
    : {};
  const { bookings: confirmedBookings, payments } = await getSettledBookings({ ...tripBookingFilter, tripId });
  confirmedBookings.sort((a, b) => a.createdAt - b.createdAt);

  // Reconcile passenger rows
  const manifestPassengers = [];
  const financials = calculateFinancials(confirmedBookings, payments);

  confirmedBookings.forEach((b) => {
    b.passengers.forEach((p) => {
      manifestPassengers.push({
        seatNumber: p.seatNumber,
        deck: p.deck || 'lower',
        seatType: p.seatType || 'seater',
        passengerName: p.name,
        age: p.age,
        gender: p.gender,
        contactEmail: b.contactDetails?.email,
        contactPhone: b.contactDetails?.phone,
        boardingPoint: b.boardingPoint?.pointName,
        boardingTime: b.boardingPoint?.time,
        droppingPoint: b.droppingPoint?.pointName,
        pnr: b.pnr,
        fare: p.fare,
      });
    });
  });

  // Sort manifest by seat number
  manifestPassengers.sort((a, b) => a.seatNumber.localeCompare(b.seatNumber, undefined, { numeric: true }));

  const bookedSeatsCount = manifestPassengers.length;
  const vacantSeatsCount = Math.max(0, trip.totalSeats - bookedSeatsCount);
  const occupancyPercentage =
    trip.totalSeats > 0 ? Math.round((bookedSeatsCount / trip.totalSeats) * 100) : 0;

  sendSuccess(res, 200, 'Trip passenger manifest generated.', {
    tripDetails: {
      tripId: trip._id,
      tripCode: trip.tripCode,
      operatorName: trip.operatorId?.name,
      busNumber: trip.busId?.busNumber,
      busName: trip.busId?.name,
      busType: trip.busId?.busType,
      route: `${trip.routeId?.sourceCity} → ${trip.routeId?.destinationCity}`,
      departureDate: trip.departureDate,
      departureTime: trip.departureTime,
      arrivalTime: trip.arrivalTime,
    },
    reconciliation: {
      totalCapacity: trip.totalSeats,
      bookedSeatsCount,
      vacantSeatsCount,
      occupancyPercentage,
      baseFareCollected: financials.baseFareRevenue,
      gstCollected: financials.gstCollected,
      totalCustomerAmountPaid: financials.grossCustomerSales,
      // Deprecated compatibility alias; this now has an explicit base-fare meaning.
      totalFareCollected: financials.baseFareRevenue,
    },
    manifest: manifestPassengers,
  });
});

/**
 * @desc    Get seat occupancy report across all scheduled trips
 * @route   GET /api/reports/occupancy-summary
 * @access  Private (Admin or Operator)
 */
const getOccupancySummary = asyncHandler(async (req, res, next) => {
  const query = { status: { $in: ['scheduled', 'boarding', 'in-transit', 'completed'] } };

  if (req.user.role === 'operator') {
    query.operatorId = req.operatorCompanyId;
  } else if (req.query.operatorId) {
    if (!mongoose.isValidObjectId(req.query.operatorId)) {
      return next(new AppError('operatorId must be a valid identifier.', 400));
    }
    query.operatorId = req.query.operatorId;
  }

  let trips = await Trip.find(query)
    .populate('busId', 'name busNumber busType totalSeats')
    .populate('operatorId', 'name')
    .populate('routeId', 'sourceCity destinationCity')
    .sort({ departureDate: -1, departureTime: 1 })
    .limit(50);

  if (req.user.role === 'operator') {
    trips = await filterOwnedTrips(req.operatorCompanyId, trips);
  }

  const tripIds = trips.map((t) => t._id);
  const scopePairs = req.user.role === 'operator'
    ? trips.map((t) => ({
      tripId: t._id,
      busId: t.busId?._id || t.busId,
      operatorId: req.operatorCompanyId,
    }))
    : null;
  const bookingBaseFilter = {
    tripId: { $in: tripIds },
    bookingStatus: { $in: ['confirmed', 'cancelled', 'failed'] },
    ...(scopePairs ? getOperatorBookingFilter(scopePairs) : {}),
  };

  const allScopedBookings = tripIds.length ? await Booking.find(bookingBaseFilter) : [];
  const allBookingIds = allScopedBookings.map((b) => b._id);
  const allScopedPayments = allBookingIds.length
    ? await Payment.find({
      bookingId: { $in: allBookingIds },
      status: { $in: ['captured', 'refunded'] },
    })
    : [];

  const paymentsByBookingId = new Map(
    allScopedPayments
      .filter((p) => p.bookingId)
      .map((p) => [p.bookingId.toString(), p])
  );

  const reportItems = trips.map((trip) => {
    const tripKey = trip._id.toString();
    const tripBookings = allScopedBookings.filter((b) => b.tripId.toString() === tripKey);
    const confirmedBookings = tripBookings.filter((b) => {
      const payment = paymentsByBookingId.get(b._id.toString());
      return isSettledBooking(b) && payment?.status === 'captured';
    });
    const confirmedPayments = confirmedBookings
      .map((b) => paymentsByBookingId.get(b._id.toString()))
      .filter(Boolean);
    const allTripPayments = tripBookings
      .map((b) => paymentsByBookingId.get(b._id.toString()))
      .filter(Boolean);

    const totalPassengers = confirmedBookings.reduce((sum, b) => sum + b.passengers.length, 0);
    const financials = calculateFinancials(confirmedBookings, confirmedPayments);
    const totalCaptured = allTripPayments.reduce((sum, p) => sum + (p.amount || 0), 0);
    const processedRefunds = allTripPayments.reduce(
      (sum, p) => sum + (p.refund?.status === 'processed' ? p.refund.amount || 0 : 0),
      0
    );

    const totalSeats = trip.busId?.totalSeats || trip.totalSeats;
    const occupancyRate =
      totalSeats > 0 ? Math.round((totalPassengers / totalSeats) * 100) : 0;

    return {
      tripId: trip._id,
      tripCode: trip.tripCode,
      operatorName: trip.operatorId?.name,
      route: `${trip.routeId?.sourceCity} → ${trip.routeId?.destinationCity}`,
      travelDate: trip.departureDate,
      departureTime: trip.departureTime,
      busNumber: trip.busId?.busNumber,
      status: trip.status,
      totalSeats,
      bookedSeats: totalPassengers,
      availableSeats: Math.max(0, totalSeats - totalPassengers),
      occupancyRate,
      revenue: financials.grossCustomerSales,
      grossCustomerSales: financials.grossCustomerSales,
      baseFareRevenue: financials.baseFareRevenue,
      gstCollected: financials.gstCollected,
      processedRefunds,
      netSettledReceipts: totalCaptured - processedRefunds,
    };
  });

  sendSuccess(res, 200, 'Occupancy reconciliation summary generated.', {
    count: reportItems.length,
    reports: reportItems,
  });
});

module.exports = {
  getDashboardStats,
  getTripManifest,
  getOccupancySummary,
  calculateFinancials,
  getSettledBookings,
  isSettledBooking,
};
