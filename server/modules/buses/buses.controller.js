const Bus = require('./Bus.model');
const Operator = require('../operators/Operator.model');
const Trip = require('../trips/Trip.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { generateSeatTemplate } = require('../../utils/seatLayoutGenerator');
const { logAuditAction } = require('../../middleware/audit');
const mongoose = require('mongoose');
const { parsePagination, literalRegex } = require('../../utils/queryValidation');
const {
  getActiveOperatorCompanyId,
  assertOperatorOwnsBus,
} = require('../../utils/operatorAuthorization');

const validateSeatTemplate = (seatTemplate, expectedCount) => {
  if (!Array.isArray(seatTemplate) || seatTemplate.length === 0) {
    throw new AppError('seatTemplate must be a non-empty array.', 400);
  }
  if (expectedCount !== undefined && seatTemplate.length !== expectedCount) {
    throw new AppError(`seatTemplate must contain exactly ${expectedCount} seats.`, 400);
  }
  const seen = new Set();
  for (const seat of seatTemplate) {
    if (!seat || typeof seat.seatNumber !== 'string' || !seat.seatNumber.trim()) {
      throw new AppError('Every seat in seatTemplate must have a valid seatNumber.', 400);
    }
    const normalized = seat.seatNumber.trim().toUpperCase();
    if (seen.has(normalized)) {
      throw new AppError(`Duplicate seatNumber ${normalized} in seatTemplate.`, 400);
    }
    seen.add(normalized);
    if (seat.basePriceOffset !== undefined && (!Number.isFinite(Number(seat.basePriceOffset)) || Number(seat.basePriceOffset) < 0)) {
      throw new AppError('seatTemplate basePriceOffset cannot be negative.', 400);
    }
  }
};

/**
 * @desc    Get buses with filter, search, pagination, and role-based scoping
 * @route   GET /api/buses
 * @access  Private/Public
 */
const getAllBuses = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 10 });

  const query = {};

  // Role scoping: Operators can ONLY view their own fleet
  if (req.user && req.user.role === 'operator') {
    query.operatorId = await getActiveOperatorCompanyId(req.user);
  } else if (req.query.operatorId) {
    if (!mongoose.isValidObjectId(req.query.operatorId)) {
      throw new AppError('operatorId must be a valid identifier.', 400);
    }
    query.operatorId = req.query.operatorId;
  }

  if (req.query.busType) {
    if (typeof req.query.busType !== 'string' || !Bus.schema.path('busType').enumValues.includes(req.query.busType)) {
      throw new AppError('busType is not supported.', 400);
    }
    query.busType = req.query.busType;
  }

  if (req.query.status) {
    if (typeof req.query.status !== 'string' || !Bus.schema.path('status').enumValues.includes(req.query.status)) {
      throw new AppError('status is not supported.', 400);
    }
    query.status = req.query.status;
  }

  if (req.query.search) {
    const searchRegex = literalRegex(req.query.search);
    if (searchRegex) query.$or = [{ busNumber: searchRegex }, { name: searchRegex }];
  }

  const [buses, total] = await Promise.all([
    Bus.find(query)
      .populate('operatorId', 'name contactPhone contactEmail')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Bus.countDocuments(query),
  ]);

  sendSuccess(res, 200, 'Buses retrieved successfully.', {
    buses,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
  });
});

/**
 * @desc    Get single bus details
 * @route   GET /api/buses/:id
 * @access  Private/Public
 */
const getBusById = asyncHandler(async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return next(new AppError('Invalid bus identifier.', 400));
  }
  const bus = await Bus.findById(req.params.id).populate('operatorId', 'name contactPhone rating');
  if (!bus) {
    return next(new AppError('Bus not found.', 404));
  }

  // Operator isolation
  if (req.user?.role === 'operator') {
    try {
      assertOperatorOwnsBus(await getActiveOperatorCompanyId(req.user), bus);
    } catch (error) {
      return next(error);
    }
  }

  sendSuccess(res, 200, 'Bus details retrieved.', { bus });
});

/**
 * @desc    Register a new bus into fleet
 * @route   POST /api/buses
 * @access  Private (Admin or Operator)
 */
const createBus = asyncHandler(async (req, res, next) => {
  let {
    busNumber,
    name,
    operatorId,
    busType,
    totalSeats,
    layoutType,
    deckType,
    seatTemplate,
    amenities,
  } = req.body;

  if (!busNumber || !name || !busType || !totalSeats) {
    return next(
      new AppError('Please provide busNumber, name, busType, and totalSeats count.', 400)
    );
  }

  const seatCount = Number(totalSeats);
  if (!Number.isInteger(seatCount) || seatCount < 1) {
    return next(new AppError('totalSeats must be a positive integer.', 400));
  }

  // Role scoping: If operator is creating, bind strictly to their operatorId
  if (req.user.role === 'operator') {
    if (!req.user.operatorId) {
      return next(
        new AppError('Your account is not linked to an active operator profile.', 400)
      );
    }
    operatorId = req.operatorCompanyId;
  } else if (!operatorId) {
    return next(new AppError('Please specify the operatorId for this bus.', 400));
  }

  // Check operator exists
  const operatorExists = await Operator.findById(operatorId);
  if (!operatorExists) {
    return next(new AppError('Specified operator does not exist.', 404));
  }

  // Format bus registration number
  const formattedBusNumber = busNumber.trim().toUpperCase().replace(/[\s-]/g, '');

  const existingBus = await Bus.findOne({ busNumber: formattedBusNumber });
  if (existingBus) {
    return next(
      new AppError(`Bus with registration number ${formattedBusNumber} already exists.`, 409)
    );
  }

  // Auto-generate seat template if not provided or incomplete
  if (!seatTemplate || !Array.isArray(seatTemplate) || seatTemplate.length === 0) {
    seatTemplate = generateSeatTemplate({
      totalSeats: seatCount,
      layoutType: layoutType || '2x2',
      busType,
      deckType: deckType || 'single',
    });
  } else {
    try {
      validateSeatTemplate(seatTemplate, seatCount);
    } catch (error) {
      return next(error);
    }
  }

  const bus = await Bus.create({
    busNumber: formattedBusNumber,
    operatorId,
    name,
    busType,
    totalSeats: seatCount,
    layoutType: layoutType || '2x2',
    deckType: deckType || 'single',
    seatTemplate,
    amenities: amenities || ['Charging Point', 'Emergency Exit'],
  });

  await logAuditAction({
    req,
    action: 'BUS_CREATE',
    entityType: 'Bus',
    entityId: bus._id,
    details: { busNumber: bus.busNumber, busType: bus.busType, operatorId },
  });

  sendSuccess(res, 201, 'Bus registered successfully.', { bus });
});

/**
 * @desc    Update bus details
 * @route   PATCH /api/buses/:id
 * @access  Private (Admin or Operator)
 */
const updateBus = asyncHandler(async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return next(new AppError('Invalid bus identifier.', 400));
  }
  const bus = await Bus.findById(req.params.id);
  if (!bus) {
    return next(new AppError('Bus not found.', 404));
  }

  // Check operator ownership
  if (req.user.role === 'operator') {
    try {
      assertOperatorOwnsBus(req.operatorCompanyId, bus);
    } catch (error) {
      return next(error);
    }
  }

  const allowedUpdates = ['name', 'status', 'amenities', 'layoutType', 'seatTemplate'];
  const updates = {};

  allowedUpdates.forEach((field) => {
    if (req.body[field] !== undefined) {
      updates[field] = req.body[field];
    }
  });

  if (updates.seatTemplate !== undefined) {
    try {
      validateSeatTemplate(updates.seatTemplate);
    } catch (error) {
      return next(error);
    }
    updates.totalSeats = updates.seatTemplate.length;
  }

  // If changing seat layout, check if bus has future scheduled trips
  if (req.body.seatTemplate || req.body.layoutType) {
    const activeTripsCount = await Trip.countDocuments({
      busId: bus._id,
      departureDate: { $gte: new Date() },
      status: { $in: ['scheduled', 'boarding'] },
    });

    if (activeTripsCount > 0) {
      return next(
        new AppError(
          `Cannot modify seat layout because this bus is assigned to ${activeTripsCount} upcoming active trips.`,
          400
        )
      );
    }
  }

  const updatedBus = await Bus.findByIdAndUpdate(req.params.id, updates, {
    new: true,
    runValidators: true,
  });

  await logAuditAction({
    req,
    action: 'BUS_UPDATE',
    entityType: 'Bus',
    entityId: bus._id,
    details: updates,
  });

  sendSuccess(res, 200, 'Bus updated successfully.', { bus: updatedBus });
});

/**
 * @desc    Deactivate or remove bus
 * @route   DELETE /api/buses/:id
 * @access  Private (Admin or Operator)
 */
const deleteBus = asyncHandler(async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return next(new AppError('Invalid bus identifier.', 400));
  }
  const bus = await Bus.findById(req.params.id);
  if (!bus) {
    return next(new AppError('Bus not found.', 404));
  }

  if (req.user.role === 'operator') {
    try {
      assertOperatorOwnsBus(req.operatorCompanyId, bus);
    } catch (error) {
      return next(error);
    }
  }

  // Prevent deletion if bus is in upcoming scheduled trips
  const activeTripsCount = await Trip.countDocuments({
    busId: bus._id,
    departureDate: { $gte: new Date() },
    status: { $in: ['scheduled', 'boarding'] },
  });

  if (activeTripsCount > 0) {
    return next(
      new AppError(
        `Cannot remove bus: it has ${activeTripsCount} scheduled future trips. Cancel or reassign those trips first.`,
        400
      )
    );
  }

  bus.status = 'inactive';
  await bus.save();

  await logAuditAction({
    req,
    action: 'BUS_DELETE',
    entityType: 'Bus',
    entityId: bus._id,
    details: { status: 'inactive' },
  });

  sendSuccess(res, 200, 'Bus deactivated successfully.', { bus });
});

module.exports = {
  getAllBuses,
  getBusById,
  createBus,
  updateBus,
  deleteBus,
};
