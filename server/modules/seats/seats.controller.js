const { asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const { getInventoryProvider } = require('../../services/inventory/InventoryRegistry');
const { acquireSeatLocks, toPublicSeat } = require('../../services/inventory/LocalInventoryProvider');

/**
 * @desc    Get all seats for a trip with automatic expired lock clearance
 * @route   GET /api/seats/trip/:tripId
 * @access  Public
 */
const getSeatsByTrip = asyncHandler(async (req, res) => {
  const provider = getInventoryProvider(req.query?.provider);
  const layout = await provider.getSeatLayout(req.params.tripId, { user: req.user });

  sendSuccess(res, 200, 'Seats retrieved successfully.', layout);
});

/**
 * @desc    Temporarily lock seats during checkout (Atomic Concurrency Protection)
 * @route   POST /api/seats/lock
 * @access  Private (Authenticated User)
 */
const lockSeats = asyncHandler(async (req, res) => {
  const { tripId, seatNumbers, provider: requestedProvider } = req.body;
  const provider = getInventoryProvider(requestedProvider);
  const { lockedSeats, lockExpiresAt } = await provider.lockSeats({
    tripId,
    seatNumbers,
    userId: req.user._id,
    userRole: req.user.role,
    operatorCompanyId: req.operatorCompanyId,
    verifyTripOpenAfterLock: true,
  });

  await logAuditAction({
    req,
    action: 'SEAT_LOCK',
    entityType: 'Seat',
    entityId: tripId,
    details: { seats: lockedSeats, lockExpiresAt, provider: provider.getProviderId() },
  });

  sendSuccess(res, 200, 'Seats locked successfully for 10 minutes.', {
    tripId,
    lockedSeats,
    lockExpiresAt,
  });
});

/**
 * @desc    Release locked seats (User deselects or checkout abandoned)
 * @route   POST /api/seats/release
 * @access  Private (Authenticated User)
 */
const releaseSeats = asyncHandler(async (req, res) => {
  const { tripId, seatNumbers, provider: requestedProvider } = req.body;
  const provider = getInventoryProvider(requestedProvider);
  const { releasedSeats, releasedCount } = await provider.releaseSeats({
    tripId,
    seatNumbers,
    userId: req.user._id,
    userRole: req.user.role,
    operatorCompanyId: req.operatorCompanyId,
  });

  if (releasedCount > 0) {
    await logAuditAction({
      req,
      action: 'SEAT_RELEASE',
      entityType: 'Seat',
      entityId: tripId,
      details: { seats: releasedSeats, releasedCount, provider: provider.getProviderId() },
    });
  }

  sendSuccess(res, 200, 'Seats released successfully.', {
    tripId,
    releasedSeats,
    releasedCount,
  });
});

module.exports = {
  getSeatsByTrip,
  lockSeats,
  releaseSeats,
  acquireSeatLocks,
  toPublicSeat,
};
