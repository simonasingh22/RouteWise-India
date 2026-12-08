const mongoose = require('mongoose');
const FoodStop = require('./FoodStop.model');
const FoodPartner = require('./FoodPartner.model');
const FoodMenuItem = require('./FoodMenuItem.model');
const FoodOrder = require('./FoodOrder.model');
const Booking = require('../bookings/Booking.model');
const Route = require('../routes/Route.model');
const Trip = require('../trips/Trip.model');
const Operator = require('../operators/Operator.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const {
  parsePagination,
  literalRegex,
  parseOptionalBoolean,
} = require('../../utils/queryValidation');
const { sameId, assertOperatorOwnsTrip } = require('../../utils/operatorAuthorization');
const { assertCanManageBooking } = require('../../utils/bookingAuthorization');
const { isValidTimeString, combineDepartureDateTime, getUTCDayRange } = require('../../utils/dateTime');
const {
  MAX_RECONCILE_BATCH_SIZE,
  MAX_RECONCILE_MAX_PAGES,
  MIN_RECONCILE_MAX_DURATION_MS,
  MAX_RECONCILE_MAX_DURATION_MS,
  SYNC_CANCELLABLE_STATUSES,
  cancelSingleOrderAtomically,
  syncFoodOrdersForBookingCancellation,
  syncFoodOrdersForTripCancellation,
  reconcileActiveFoodOrdersForCancelledParents,
  orchestrateCancelledParentReconciliation,
} = require('./foodOrderSync.service');

const ALLOWED_MENU_CATEGORIES = ['snacks', 'meals', 'beverages', 'combos'];
const ELIGIBLE_TRIP_STATUSES = ['scheduled', 'boarding', 'in-transit'];
const MAX_FOOD_ORDER_LINES = 20;
const LISTING_RECONCILE_MAX_DURATION_MS = 2500;
const LISTING_RECONCILE_MAX_TOTAL_PAGES = 5;
const LISTING_RECONCILE_MAX_TOTAL_ORDERS = 500;
const LISTING_RECONCILE_MAX_PAGES_PER_PARENT = 2;
const FOOD_ORDER_STATUSES = FoodOrder.FOOD_ORDER_STATUSES || [
  'pending',
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'delivered',
  'cancelled',
];

const requireValidObjectId = (id, label = 'identifier') => {
  if (!id || !mongoose.isValidObjectId(id)) {
    throw new AppError(`Invalid ${label}.`, 400);
  }
  return id;
};

const assertOperatorAuthorizedForRoute = async (operatorCompanyId, routeId) => {
  const hasRouteTrip = await Trip.exists({ routeId, operatorId: operatorCompanyId });
  if (!hasRouteTrip) {
    throw new AppError('Route not found or not authorized for your operator company.', 404);
  }
};

const matchRouteStop = (route, { stopName, stopOrder }) => {
  if (!route || !route.isActive) {
    throw new AppError('Route not found or is inactive.', 400);
  }
  const routeStops = Array.isArray(route.stops) ? route.stops : [];
  if (routeStops.length === 0) {
    throw new AppError('Selected route does not define any intermediate or terminal stops.', 400);
  }

  let parsedOrder;
  if (stopOrder !== undefined) {
    const numOrder = Number(stopOrder);
    if (!Number.isInteger(numOrder) || numOrder < 1) {
      throw new AppError('stopOrder must be a positive whole number.', 400);
    }
    parsedOrder = numOrder;
  }

  const normalizedInputName = typeof stopName === 'string' ? stopName.trim().toLowerCase() : '';
  if (!normalizedInputName && parsedOrder === undefined) {
    throw new AppError('Please provide a valid stopName or stopOrder matching the route.', 400);
  }

  const matched = routeStops.find((stop) => {
    const stopOrderMatch = parsedOrder !== undefined ? Number(stop.order) === parsedOrder : true;
    const stopNameMatch = normalizedInputName
      ? String(stop.stopName || '').trim().toLowerCase() === normalizedInputName
      : true;
    return stopOrderMatch && stopNameMatch;
  });

  if (!matched) {
    throw new AppError('Selected stop does not exist on this route.', 400);
  }

  return matched;
};

const assertCanManagePartner = (req, partner) => {
  if (!partner) {
    throw new AppError('Food partner not found.', 404);
  }
  if (req.user.role === 'admin') return;
  if (req.user.role === 'operator') {
    if (!partner.operatorId || !sameId(partner.operatorId, req.operatorCompanyId)) {
      throw new AppError('Food partner not found.', 404);
    }
    return;
  }
  throw new AppError('You do not have permission to manage food partners.', 403);
};

const validateMenuPrice = (value) => {
  const num = Number(value);
  if (value === null || value === '' || typeof value === 'boolean' || !Number.isFinite(num) || num < 1 || num > 10000) {
    throw new AppError('price must be a number between ₹1 and ₹10,000.', 400);
  }
  return Math.round(num * 100) / 100;
};

const validateMaxQuantity = (value) => {
  const num = Number(value);
  if (value === null || value === '' || typeof value === 'boolean' || !Number.isInteger(num) || num < 1 || num > 20) {
    throw new AppError('maxQuantityPerOrder must be a whole number between 1 and 20.', 400);
  }
  return num;
};

// ─── FOOD STOPS ───────────────────────────────────────────────────────────

/**
 * @desc    List food stops (Admin: all; Operator: stops on authorized company routes)
 * @route   GET /api/food/stops
 * @access  Private (Admin or Operator)
 */
const listFoodStops = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
  const query = {};

  if (req.query.isActive !== undefined) {
    query.isActive = parseOptionalBoolean(req.query.isActive, 'isActive');
  }

  if (req.query.routeId) {
    requireValidObjectId(req.query.routeId, 'routeId');
    query.routeId = req.query.routeId;
  }

  if (req.user.role === 'operator') {
    const authorizedRouteIds = await Trip.distinct('routeId', { operatorId: req.operatorCompanyId });
    if (query.routeId) {
      const ownsRequested = authorizedRouteIds.some((id) => sameId(id, query.routeId));
      if (!ownsRequested) {
        return sendSuccess(res, 200, 'Food stops retrieved.', {
          foodStops: [],
          pagination: { total: 0, page, limit, pages: 0 },
        });
      }
    } else {
      query.routeId = { $in: authorizedRouteIds };
    }
  }

  if (req.query.search) {
    const searchRegex = literalRegex(req.query.search);
    if (searchRegex) {
      query.$or = [{ stopName: searchRegex }, { city: searchRegex }];
    }
  }

  const [foodStops, total] = await Promise.all([
    FoodStop.find(query)
      .populate('routeId', 'sourceCity destinationCity isActive')
      .sort({ routeId: 1, stopOrder: 1 })
      .skip(skip)
      .limit(limit),
    FoodStop.countDocuments(query),
  ]);

  sendSuccess(res, 200, 'Food stops retrieved.', {
    foodStops,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
  });
});

/**
 * @desc    Create a supported food stop validated against an existing route's stops
 * @route   POST /api/food/stops
 * @access  Private (Admin or Operator)
 */
const createFoodStop = asyncHandler(async (req, res, next) => {
  const {
    routeId,
    stopName,
    stopOrder,
    landmark,
    pickupInstructions,
    cutoffMinutesBeforeStop = 30,
  } = req.body || {};

  requireValidObjectId(routeId, 'routeId');

  if (req.user.role === 'operator') {
    await assertOperatorAuthorizedForRoute(req.operatorCompanyId, routeId);
  }

  const route = await Route.findById(routeId);
  const matchedStop = matchRouteStop(route, { stopName, stopOrder });

  const cutoffNum = Number(cutoffMinutesBeforeStop);
  if (!Number.isInteger(cutoffNum) || cutoffNum < 5 || cutoffNum > 360) {
    return next(new AppError('cutoffMinutesBeforeStop must be a whole number between 5 and 360.', 400));
  }

  const normalizedName = String(matchedStop.stopName).trim().toLowerCase();
  const duplicate = await FoodStop.findOne({ routeId, normalizedStopName: normalizedName });
  if (duplicate) {
    return next(new AppError('This stop is already registered for food pre-order on this route.', 409));
  }

  const foodStop = await FoodStop.create({
    routeId: route._id,
    stopName: String(matchedStop.stopName).trim(),
    normalizedStopName: normalizedName,
    stopOrder: Number(matchedStop.order),
    city: String(matchedStop.city).trim(),
    landmark: typeof landmark === 'string' ? landmark.trim() : (matchedStop.landmark || ''),
    pickupInstructions: typeof pickupInstructions === 'string' ? pickupInstructions.trim() : '',
    cutoffMinutesBeforeStop: cutoffNum,
    estimatedDurationOffsetMinutes: Number(matchedStop.durationOffsetMinutes || 0),
    isActive: true,
  });

  await logAuditAction({
    req,
    action: 'FOOD_STOP_CREATE',
    entityType: 'FoodStop',
    entityId: foodStop._id,
    details: { routeId: String(route._id), stopName: foodStop.stopName, stopOrder: foodStop.stopOrder },
  });

  sendSuccess(res, 201, 'Food stop created successfully.', { foodStop });
});

/**
 * @desc    Update food stop details or active status
 * @route   PATCH /api/food/stops/:id
 * @access  Private (Admin or Operator)
 */
const updateFoodStop = asyncHandler(async (req, res, next) => {
  requireValidObjectId(req.params.id, 'foodStopId');
  const foodStop = await FoodStop.findById(req.params.id);
  if (!foodStop) {
    return next(new AppError('Food stop not found.', 404));
  }

  if (req.user.role === 'operator') {
    await assertOperatorAuthorizedForRoute(req.operatorCompanyId, foodStop.routeId);
  }

  const {
    stopName,
    stopOrder,
    landmark,
    pickupInstructions,
    cutoffMinutesBeforeStop,
    isActive,
  } = req.body || {};

  if (stopName !== undefined || stopOrder !== undefined) {
    const route = await Route.findById(foodStop.routeId);
    const matchedStop = matchRouteStop(route, {
      stopName: stopName ?? foodStop.stopName,
      stopOrder: stopOrder ?? foodStop.stopOrder,
    });
    foodStop.stopName = String(matchedStop.stopName).trim();
    foodStop.normalizedStopName = foodStop.stopName.toLowerCase();
    foodStop.stopOrder = Number(matchedStop.order);
    foodStop.city = String(matchedStop.city).trim();
    foodStop.estimatedDurationOffsetMinutes = Number(matchedStop.durationOffsetMinutes || 0);
  }

  if (landmark !== undefined) {
    if (typeof landmark !== 'string') return next(new AppError('landmark must be a string.', 400));
    foodStop.landmark = landmark.trim();
  }
  if (pickupInstructions !== undefined) {
    if (typeof pickupInstructions !== 'string') return next(new AppError('pickupInstructions must be a string.', 400));
    foodStop.pickupInstructions = pickupInstructions.trim();
  }
  if (cutoffMinutesBeforeStop !== undefined) {
    const cutoffNum = Number(cutoffMinutesBeforeStop);
    if (!Number.isInteger(cutoffNum) || cutoffNum < 5 || cutoffNum > 360) {
      return next(new AppError('cutoffMinutesBeforeStop must be a whole number between 5 and 360.', 400));
    }
    foodStop.cutoffMinutesBeforeStop = cutoffNum;
  }
  if (isActive !== undefined) {
    if (typeof isActive !== 'boolean') return next(new AppError('isActive must be a boolean.', 400));
    foodStop.isActive = isActive;
  }

  await foodStop.save();

  await logAuditAction({
    req,
    action: 'FOOD_STOP_UPDATE',
    entityType: 'FoodStop',
    entityId: foodStop._id,
    details: { isActive: foodStop.isActive, cutoffMinutesBeforeStop: foodStop.cutoffMinutesBeforeStop },
  });

  sendSuccess(res, 200, 'Food stop updated successfully.', { foodStop });
});

/**
 * @desc    Deactivate food stop safely (never destroys historical records)
 * @route   DELETE /api/food/stops/:id
 * @access  Private (Admin or Operator)
 */
const deactivateFoodStop = asyncHandler(async (req, res, next) => {
  requireValidObjectId(req.params.id, 'foodStopId');
  const foodStop = await FoodStop.findById(req.params.id);
  if (!foodStop) {
    return next(new AppError('Food stop not found.', 404));
  }

  if (req.user.role === 'operator') {
    await assertOperatorAuthorizedForRoute(req.operatorCompanyId, foodStop.routeId);
  }

  const hasHistoricalOrders = await FoodOrder.exists({ foodStopId: foodStop._id });
  if (hasHistoricalOrders) {
    return next(
      new AppError(
        'Cannot delete a food stop referenced by existing food orders. Deactivate it via PATCH instead.',
        409
      )
    );
  }

  const hasActivePartners = await FoodPartner.exists({ foodStopId: foodStop._id, isActive: true });
  if (hasActivePartners) {
    return next(
      new AppError('Cannot deactivate food stop while active food partners remain linked to it.', 409)
    );
  }

  foodStop.isActive = false;
  await foodStop.save();

  await logAuditAction({
    req,
    action: 'FOOD_STOP_DEACTIVATE',
    entityType: 'FoodStop',
    entityId: foodStop._id,
    details: { isActive: false },
  });

  sendSuccess(res, 200, 'Food stop deactivated successfully.', { foodStop });
});

// ─── FOOD PARTNERS ────────────────────────────────────────────────────────

/**
 * @desc    List food partners (Admin: all including platform-wide; Operator: own company only)
 * @route   GET /api/food/partners
 * @access  Private (Admin or Operator)
 */
const listFoodPartners = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
  const query = {};

  if (req.user.role === 'operator') {
    query.operatorId = req.operatorCompanyId;
  } else if (req.query.operatorId !== undefined) {
    if (req.query.operatorId === 'platform' || req.query.operatorId === 'null') {
      query.operatorId = null;
    } else if (req.query.operatorId) {
      requireValidObjectId(req.query.operatorId, 'operatorId');
      query.operatorId = req.query.operatorId;
    }
  }

  if (req.query.foodStopId) {
    requireValidObjectId(req.query.foodStopId, 'foodStopId');
    query.foodStopId = req.query.foodStopId;
  }

  if (req.query.isActive !== undefined) {
    query.isActive = parseOptionalBoolean(req.query.isActive, 'isActive');
  }

  if (req.query.search) {
    const searchRegex = literalRegex(req.query.search);
    if (searchRegex) query.name = searchRegex;
  }

  const [partners, total] = await Promise.all([
    FoodPartner.find(query)
      .populate('foodStopId', 'stopName city routeId isActive')
      .populate('operatorId', 'name isActive')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    FoodPartner.countDocuments(query),
  ]);

  sendSuccess(res, 200, 'Food partners retrieved.', {
    partners,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
  });
});

/**
 * @desc    Create a food partner (Hybrid: Admin platform/company; Operator own company only)
 * @route   POST /api/food/partners
 * @access  Private (Admin or Operator)
 */
const createFoodPartner = asyncHandler(async (req, res, next) => {
  const {
    name,
    foodStopId,
    operatorId: requestedOperatorId,
    contactPhone,
    operatingHours,
    prepLeadMinutes = 15,
    isAcceptingOrders = true,
  } = req.body || {};

  if (typeof name !== 'string' || name.trim().length < 2) {
    return next(new AppError('Partner name must be at least 2 characters.', 400));
  }
  requireValidObjectId(foodStopId, 'foodStopId');

  const foodStop = await FoodStop.findById(foodStopId);
  if (!foodStop || !foodStop.isActive) {
    return next(new AppError('Selected food stop does not exist or is inactive.', 400));
  }

  let resolvedOperatorId = null;
  if (req.user.role === 'operator') {
    await assertOperatorAuthorizedForRoute(req.operatorCompanyId, foodStop.routeId);
    resolvedOperatorId = req.operatorCompanyId;
  } else if (requestedOperatorId !== undefined && requestedOperatorId !== null && requestedOperatorId !== '') {
    requireValidObjectId(requestedOperatorId, 'operatorId');
    const op = await Operator.findById(requestedOperatorId).select('_id isActive');
    if (!op || !op.isActive) {
      return next(new AppError('Selected operator does not exist or is inactive.', 400));
    }
    resolvedOperatorId = op._id;
  }

  const prepNum = Number(prepLeadMinutes);
  if (!Number.isInteger(prepNum) || prepNum < 5 || prepNum > 120) {
    return next(new AppError('prepLeadMinutes must be a whole number between 5 and 120.', 400));
  }

  const openTime = operatingHours?.openTime ?? '06:00';
  const closeTime = operatingHours?.closeTime ?? '23:00';
  if (!isValidTimeString(openTime) || !isValidTimeString(closeTime)) {
    return next(new AppError('operatingHours openTime and closeTime must use 24-hour HH:mm format.', 400));
  }

  const partner = await FoodPartner.create({
    name: name.trim(),
    foodStopId: foodStop._id,
    operatorId: resolvedOperatorId,
    contactPhone: typeof contactPhone === 'string' && contactPhone.trim() ? contactPhone.trim() : null,
    operatingHours: { openTime, closeTime },
    prepLeadMinutes: prepNum,
    isAcceptingOrders: Boolean(isAcceptingOrders),
    isActive: true,
  });

  await logAuditAction({
    req,
    action: 'FOOD_PARTNER_CREATE',
    entityType: 'FoodPartner',
    entityId: partner._id,
    details: {
      name: partner.name,
      foodStopId: String(foodStop._id),
      operatorId: resolvedOperatorId ? String(resolvedOperatorId) : 'platform',
    },
  });

  sendSuccess(res, 201, 'Food partner created successfully.', { partner });
});

/**
 * @desc    Update food partner details or toggle active/accepting status
 * @route   PATCH /api/food/partners/:id
 * @access  Private (Admin or Owning Operator)
 */
const updateFoodPartner = asyncHandler(async (req, res, next) => {
  requireValidObjectId(req.params.id, 'partnerId');
  const partner = await FoodPartner.findById(req.params.id);
  assertCanManagePartner(req, partner);

  const {
    name,
    contactPhone,
    operatingHours,
    prepLeadMinutes,
    isAcceptingOrders,
    isActive,
  } = req.body || {};

  if (name !== undefined) {
    if (typeof name !== 'string' || name.trim().length < 2) {
      return next(new AppError('Partner name must be at least 2 characters.', 400));
    }
    partner.name = name.trim();
  }
  if (contactPhone !== undefined) {
    if (contactPhone !== null && contactPhone !== '' && (typeof contactPhone !== 'string' || !/^[6-9]\d{9}$/.test(contactPhone.trim()))) {
      return next(new AppError('Invalid 10-digit Indian mobile number.', 400));
    }
    partner.contactPhone = typeof contactPhone === 'string' && contactPhone.trim() ? contactPhone.trim() : null;
  }
  if (operatingHours !== undefined) {
    const openTime = operatingHours?.openTime ?? partner.operatingHours?.openTime ?? '06:00';
    const closeTime = operatingHours?.closeTime ?? partner.operatingHours?.closeTime ?? '23:00';
    if (!isValidTimeString(openTime) || !isValidTimeString(closeTime)) {
      return next(new AppError('operatingHours openTime and closeTime must use 24-hour HH:mm format.', 400));
    }
    partner.operatingHours = { openTime, closeTime };
  }
  if (prepLeadMinutes !== undefined) {
    const prepNum = Number(prepLeadMinutes);
    if (!Number.isInteger(prepNum) || prepNum < 5 || prepNum > 120) {
      return next(new AppError('prepLeadMinutes must be a whole number between 5 and 120.', 400));
    }
    partner.prepLeadMinutes = prepNum;
  }
  if (isAcceptingOrders !== undefined) {
    if (typeof isAcceptingOrders !== 'boolean') {
      return next(new AppError('isAcceptingOrders must be a boolean.', 400));
    }
    partner.isAcceptingOrders = isAcceptingOrders;
  }
  if (isActive !== undefined) {
    if (typeof isActive !== 'boolean') {
      return next(new AppError('isActive must be a boolean.', 400));
    }
    partner.isActive = isActive;
    if (!isActive) partner.isAcceptingOrders = false;
  }

  await partner.save();

  await logAuditAction({
    req,
    action: 'FOOD_PARTNER_UPDATE',
    entityType: 'FoodPartner',
    entityId: partner._id,
    details: { isActive: partner.isActive, isAcceptingOrders: partner.isAcceptingOrders },
  });

  sendSuccess(res, 200, 'Food partner updated successfully.', { partner });
});

/**
 * @desc    Deactivate food partner safely (never deletes records referenced by orders)
 * @route   DELETE /api/food/partners/:id
 * @access  Private (Admin or Owning Operator)
 */
const deactivateFoodPartner = asyncHandler(async (req, res, next) => {
  requireValidObjectId(req.params.id, 'partnerId');
  const partner = await FoodPartner.findById(req.params.id);
  assertCanManagePartner(req, partner);

  const hasHistoricalOrders = await FoodOrder.exists({ partnerId: partner._id });
  if (hasHistoricalOrders) {
    return next(
      new AppError(
        'Cannot delete a food partner referenced by existing food orders. Deactivate it via PATCH instead.',
        409
      )
    );
  }

  partner.isActive = false;
  partner.isAcceptingOrders = false;
  await partner.save();

  await logAuditAction({
    req,
    action: 'FOOD_PARTNER_DEACTIVATE',
    entityType: 'FoodPartner',
    entityId: partner._id,
    details: { isActive: false },
  });

  sendSuccess(res, 200, 'Food partner deactivated successfully.', { partner });
});

// ─── FOOD MENU ITEMS ──────────────────────────────────────────────────────

/**
 * @desc    List menu items for a partner (enforces partner ownership for operators)
 * @route   GET /api/food/partners/:partnerId/menu
 * @access  Private (Admin or Owning Operator)
 */
const listPartnerMenu = asyncHandler(async (req, res) => {
  requireValidObjectId(req.params.partnerId, 'partnerId');
  const partner = await FoodPartner.findById(req.params.partnerId);
  assertCanManagePartner(req, partner);

  const query = { partnerId: partner._id };
  if (req.query.isAvailable !== undefined) {
    query.isAvailable = parseOptionalBoolean(req.query.isAvailable, 'isAvailable');
  }
  if (req.query.isActive !== undefined) {
    query.isActive = parseOptionalBoolean(req.query.isActive, 'isActive');
  }

  const menuItems = await FoodMenuItem.find(query).sort({ sortOrder: 1, name: 1 });
  sendSuccess(res, 200, 'Partner menu retrieved successfully.', {
    partnerId: partner._id,
    menuItems,
  });
});

/**
 * @desc    Create a menu item under an owned food partner
 * @route   POST /api/food/partners/:partnerId/menu
 * @access  Private (Admin or Owning Operator)
 */
const createMenuItem = asyncHandler(async (req, res, next) => {
  requireValidObjectId(req.params.partnerId, 'partnerId');
  const partner = await FoodPartner.findById(req.params.partnerId);
  assertCanManagePartner(req, partner);

  if (!partner.isActive) {
    return next(new AppError('Cannot add menu items to an inactive food partner.', 400));
  }

  const {
    name,
    description = '',
    category = 'meals',
    isVegetarian = true,
    price,
    isAvailable = true,
    maxQuantityPerOrder = 5,
    sortOrder = 0,
  } = req.body || {};

  if (typeof name !== 'string' || name.trim().length < 2) {
    return next(new AppError('Menu item name must be at least 2 characters.', 400));
  }
  if (typeof description !== 'string') {
    return next(new AppError('description must be a string.', 400));
  }
  if (!ALLOWED_MENU_CATEGORIES.includes(category)) {
    return next(new AppError(`category must be one of: ${ALLOWED_MENU_CATEGORIES.join(', ')}`, 400));
  }
  if (typeof isVegetarian !== 'boolean' || typeof isAvailable !== 'boolean') {
    return next(new AppError('isVegetarian and isAvailable must be booleans.', 400));
  }

  const validatedPrice = validateMenuPrice(price);
  const validatedMaxQty = validateMaxQuantity(maxQuantityPerOrder);
  const sortNum = Number(sortOrder);
  if (!Number.isFinite(sortNum) || sortNum < 0) {
    return next(new AppError('sortOrder must be a non-negative number.', 400));
  }

  const menuItem = await FoodMenuItem.create({
    partnerId: partner._id,
    name: name.trim(),
    description: description.trim(),
    category,
    isVegetarian,
    price: validatedPrice,
    isAvailable,
    maxQuantityPerOrder: validatedMaxQty,
    sortOrder: sortNum,
    isActive: true,
  });

  await logAuditAction({
    req,
    action: 'FOOD_MENU_CREATE',
    entityType: 'FoodMenuItem',
    entityId: menuItem._id,
    details: { partnerId: String(partner._id), name: menuItem.name, price: menuItem.price },
  });

  sendSuccess(res, 201, 'Menu item created successfully.', { menuItem });
});

/**
 * @desc    Update menu item price, availability, or metadata (enforces partner ownership)
 * @route   PATCH /api/food/menu/:itemId
 * @access  Private (Admin or Owning Operator)
 */
const updateMenuItem = asyncHandler(async (req, res, next) => {
  requireValidObjectId(req.params.itemId, 'itemId');
  const menuItem = await FoodMenuItem.findById(req.params.itemId);
  if (!menuItem) {
    return next(new AppError('Menu item not found.', 404));
  }

  const partner = await FoodPartner.findById(menuItem.partnerId);
  assertCanManagePartner(req, partner);

  const {
    name,
    description,
    category,
    isVegetarian,
    price,
    isAvailable,
    maxQuantityPerOrder,
    sortOrder,
    isActive,
  } = req.body || {};

  if (name !== undefined) {
    if (typeof name !== 'string' || name.trim().length < 2) {
      return next(new AppError('Menu item name must be at least 2 characters.', 400));
    }
    menuItem.name = name.trim();
  }
  if (description !== undefined) {
    if (typeof description !== 'string') return next(new AppError('description must be a string.', 400));
    menuItem.description = description.trim();
  }
  if (category !== undefined) {
    if (!ALLOWED_MENU_CATEGORIES.includes(category)) {
      return next(new AppError(`category must be one of: ${ALLOWED_MENU_CATEGORIES.join(', ')}`, 400));
    }
    menuItem.category = category;
  }
  if (isVegetarian !== undefined) {
    if (typeof isVegetarian !== 'boolean') return next(new AppError('isVegetarian must be a boolean.', 400));
    menuItem.isVegetarian = isVegetarian;
  }
  if (price !== undefined) {
    menuItem.price = validateMenuPrice(price);
  }
  if (isAvailable !== undefined) {
    if (typeof isAvailable !== 'boolean') return next(new AppError('isAvailable must be a boolean.', 400));
    menuItem.isAvailable = isAvailable;
  }
  if (maxQuantityPerOrder !== undefined) {
    menuItem.maxQuantityPerOrder = validateMaxQuantity(maxQuantityPerOrder);
  }
  if (sortOrder !== undefined) {
    const sortNum = Number(sortOrder);
    if (!Number.isFinite(sortNum) || sortNum < 0) {
      return next(new AppError('sortOrder must be a non-negative number.', 400));
    }
    menuItem.sortOrder = sortNum;
  }
  if (isActive !== undefined) {
    if (typeof isActive !== 'boolean') return next(new AppError('isActive must be a boolean.', 400));
    menuItem.isActive = isActive;
    if (!isActive) menuItem.isAvailable = false;
  }

  await menuItem.save();

  await logAuditAction({
    req,
    action: 'FOOD_MENU_UPDATE',
    entityType: 'FoodMenuItem',
    entityId: menuItem._id,
    details: { price: menuItem.price, isAvailable: menuItem.isAvailable, isActive: menuItem.isActive },
  });

  sendSuccess(res, 200, 'Menu item updated successfully.', { menuItem });
});

/**
 * @desc    Deactivate menu item safely (never deletes items referenced by historical orders)
 * @route   DELETE /api/food/menu/:itemId
 * @access  Private (Admin or Owning Operator)
 */
const deactivateMenuItem = asyncHandler(async (req, res, next) => {
  requireValidObjectId(req.params.itemId, 'itemId');
  const menuItem = await FoodMenuItem.findById(req.params.itemId);
  if (!menuItem) {
    return next(new AppError('Menu item not found.', 404));
  }

  const partner = await FoodPartner.findById(menuItem.partnerId);
  assertCanManagePartner(req, partner);

  const hasHistoricalOrders = await FoodOrder.exists({ 'items.menuItemId': menuItem._id });
  if (hasHistoricalOrders) {
    return next(
      new AppError(
        'Cannot delete a menu item referenced by existing food orders. Mark it unavailable or inactive via PATCH instead.',
        409
      )
    );
  }

  menuItem.isActive = false;
  menuItem.isAvailable = false;
  await menuItem.save();

  await logAuditAction({
    req,
    action: 'FOOD_MENU_DEACTIVATE',
    entityType: 'FoodMenuItem',
    entityId: menuItem._id,
    details: { isActive: false },
  });

  sendSuccess(res, 200, 'Menu item deactivated successfully.', { menuItem });
});

// ──────────────────────────────────────────────────────────────────────────────
// Phase 2B.3 — Passenger Food Order Creation & Retrieval
// ──────────────────────────────────────────────────────────────────────────────

const toIdString = (value) => {
  if (!value) return '';
  if (typeof value === 'object' && value._id) return String(value._id);
  return String(value);
};

const computeStopTiming = ({ departureMoment, foodStop, partner, now = new Date() }) => {
  const offsetMinutes = Number(foodStop.estimatedDurationOffsetMinutes || 0);
  const estimatedArrivalAt = new Date(departureMoment.getTime() + offsetMinutes * 60 * 1000);
  const stopCutoffMinutes = Number(foodStop.cutoffMinutesBeforeStop || 0);
  const partnerLeadMinutes = Number(partner?.prepLeadMinutes || 0);
  const effectiveLeadMinutes = Math.max(stopCutoffMinutes, partnerLeadMinutes);
  const cutoffAt = new Date(estimatedArrivalAt.getTime() - effectiveLeadMinutes * 60 * 1000);
  return {
    estimatedArrivalAt,
    estimatedDurationOffsetMinutes: offsetMinutes,
    arrivalEstimateNote:
      'Estimated stop arrival computed from scheduled trip departure plus route offset; actual arrival may vary with road conditions.',
    effectiveLeadMinutes,
    cutoffAt,
    isOrderWindowOpen: now.getTime() < cutoffAt.getTime(),
  };
};

const loadEligibleBookingAndTrip = async (bookingId, userId, { requireFoodEnabled = true } = {}) => {
  requireValidObjectId(bookingId, 'booking ID');

  const booking = await Booking.findById(bookingId);
  if (!booking || !sameId(booking.userId, userId)) {
    throw new AppError('Booking not found.', 404);
  }

  if (booking.cancellation?.isCancelled || booking.bookingStatus === 'cancelled') {
    throw new AppError('Food pre-ordering is not available for cancelled bookings.', 409);
  }
  if (booking.bookingStatus !== 'confirmed') {
    throw new AppError('Food pre-ordering is only available for confirmed bookings.', 409);
  }
  if (booking.paymentStatus !== 'paid') {
    throw new AppError('Food pre-ordering is only available for paid bookings.', 409);
  }

  const trip = await Trip.findById(booking.tripId);
  if (!trip) {
    throw new AppError('Associated trip not found.', 404);
  }
  if (!ELIGIBLE_TRIP_STATUSES.includes(trip.status)) {
    throw new AppError(
      `Food pre-ordering is unavailable because the trip is ${trip.status}.`,
      409
    );
  }

  if (requireFoodEnabled && !trip.foodPreorderEnabled) {
    throw new AppError('Food pre-ordering is not enabled for this trip.', 409);
  }

  const departureMoment = combineDepartureDateTime(trip.departureDate, trip.departureTime);
  if (!departureMoment || Number.isNaN(departureMoment.getTime())) {
    throw new AppError('Trip schedule is invalid for food cutoff calculation.', 409);
  }

  return { booking, trip, departureMoment };
};

const normalizeOrderItemsInput = (rawItems) => {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new AppError('At least one menu item must be selected.', 400);
  }
  if (rawItems.length > MAX_FOOD_ORDER_LINES) {
    throw new AppError(`A food order cannot contain more than ${MAX_FOOD_ORDER_LINES} item lines.`, 400);
  }

  const seenIds = new Set();
  return rawItems.map((entry, idx) => {
    if (!entry || typeof entry !== 'object') {
      throw new AppError(`Order item at position ${idx + 1} is invalid.`, 400);
    }
    const menuItemId = requireValidObjectId(entry.menuItemId, `items[${idx}].menuItemId`);
    const normalizedId = toIdString(menuItemId);
    if (seenIds.has(normalizedId)) {
      throw new AppError('Duplicate menuItemId entries are not allowed; combine quantities on one line.', 400);
    }
    seenIds.add(normalizedId);

    const qty = entry.quantity;
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1) {
      throw new AppError('Item quantity must be a whole integer of at least 1.', 400);
    }

    return { menuItemId: normalizedId, quantity: qty };
  });
};

const buildFoodOrderSignature = ({ bookingId, foodStopId, partnerId, items, specialInstructions }) => {
  const normalizedLines = (items || [])
    .map((line) => `${toIdString(line.menuItemId)}:${Number(line.quantity)}`)
    .sort();
  return JSON.stringify({
    bookingId: toIdString(bookingId),
    foodStopId: toIdString(foodStopId),
    partnerId: toIdString(partnerId),
    items: normalizedLines,
    specialInstructions: String(specialInstructions || '').trim(),
  });
};

// @desc    Get eligible food pickup stops, active partners, and available menu items for a booking
// @route   GET /api/food/bookings/:bookingId/options
// @access  Private (Booking Owner)
const getPassengerFoodOptions = asyncHandler(async (req, res) => {
  const { booking, trip, departureMoment } = await loadEligibleBookingAndTrip(
    req.params.bookingId,
    req.user._id,
    { requireFoodEnabled: false }
  );

  const enabledStopIds = Array.isArray(trip.enabledFoodStopIds)
    ? trip.enabledFoodStopIds.map(toIdString).filter(Boolean)
    : [];

  if (!trip.foodPreorderEnabled || enabledStopIds.length === 0) {
    return sendSuccess(res, 200, 'Food pre-ordering is not enabled for this trip.', {
      booking: {
        _id: booking._id,
        pnr: booking.pnr,
        bookingStatus: booking.bookingStatus,
        paymentStatus: booking.paymentStatus,
      },
      trip: {
        _id: trip._id,
        departureDate: trip.departureDate,
        departureTime: trip.departureTime,
        status: trip.status,
        foodPreorderEnabled: Boolean(trip.foodPreorderEnabled),
      },
      foodPreorderEnabled: false,
      stops: [],
    });
  }

  const rawStops = await FoodStop.find({
    _id: { $in: enabledStopIds },
    routeId: trip.routeId,
    isActive: true,
  }).sort({ stopOrder: 1, stopName: 1 });

  const enabledStopSet = new Set(enabledStopIds);
  const activeStops = (rawStops || []).filter(
    (stop) =>
      stop &&
      stop.isActive === true &&
      enabledStopSet.has(toIdString(stop._id)) &&
      sameId(stop.routeId, trip.routeId)
  );

  if (activeStops.length === 0) {
    return sendSuccess(res, 200, 'No active food pickup stops are currently available for this trip.', {
      booking: {
        _id: booking._id,
        pnr: booking.pnr,
        bookingStatus: booking.bookingStatus,
        paymentStatus: booking.paymentStatus,
      },
      trip: {
        _id: trip._id,
        departureDate: trip.departureDate,
        departureTime: trip.departureTime,
        status: trip.status,
        foodPreorderEnabled: true,
      },
      foodPreorderEnabled: true,
      stops: [],
    });
  }

  const activeStopIds = activeStops.map((s) => s._id);
  const rawPartners = await FoodPartner.find({
    foodStopId: { $in: activeStopIds },
    isActive: true,
    isAcceptingOrders: true,
    $or: [
      { operatorId: null },
      { operatorId: { $exists: false } },
      { operatorId: trip.operatorId },
    ],
  }).sort({ name: 1 });

  const activePartners = (rawPartners || []).filter(
    (partner) =>
      partner &&
      partner.isActive === true &&
      partner.isAcceptingOrders === true &&
      (!partner.operatorId || sameId(partner.operatorId, trip.operatorId))
  );

  const partnerIds = activePartners.map((p) => p._id);
  const rawMenuItems =
    partnerIds.length > 0
      ? await FoodMenuItem.find({
          partnerId: { $in: partnerIds },
          isActive: true,
          isAvailable: true,
        }).sort({ category: 1, sortOrder: 1, name: 1 })
      : [];

  const menuByPartner = new Map();
  for (const item of rawMenuItems || []) {
    if (!item || item.isActive !== true || item.isAvailable !== true) continue;
    const key = toIdString(item.partnerId);
    if (!menuByPartner.has(key)) menuByPartner.set(key, []);
    menuByPartner.get(key).push({
      _id: item._id,
      name: item.name,
      description: item.description,
      category: item.category,
      isVegetarian: Boolean(item.isVegetarian),
      price: item.price,
      maxQuantityPerOrder: item.maxQuantityPerOrder,
    });
  }

  const stopMap = new Map(activeStops.map((s) => [toIdString(s._id), s]));
  const partnersByStop = new Map();
  const now = new Date();

  for (const partner of activePartners) {
    const stopIdKey = toIdString(partner.foodStopId);
    const stopDoc = stopMap.get(stopIdKey);
    if (!stopDoc) continue;

    const timing = computeStopTiming({
      departureMoment,
      foodStop: stopDoc,
      partner,
      now,
    });

    if (!partnersByStop.has(stopIdKey)) partnersByStop.set(stopIdKey, []);
    partnersByStop.get(stopIdKey).push({
      _id: partner._id,
      name: partner.name,
      contactPhone: partner.contactPhone,
      operatingHours: partner.operatingHours,
      prepLeadMinutes: partner.prepLeadMinutes,
      cutoffAt: timing.cutoffAt,
      effectiveLeadMinutes: timing.effectiveLeadMinutes,
      isOrderWindowOpen: timing.isOrderWindowOpen,
      menuItems: menuByPartner.get(toIdString(partner._id)) || [],
    });
  }

  const stops = activeStops.map((stop) => {
    const offsetMinutes = Number(stop.estimatedDurationOffsetMinutes || 0);
    const estimatedArrivalAt = new Date(departureMoment.getTime() + offsetMinutes * 60 * 1000);
    return {
      _id: stop._id,
      stopName: stop.stopName,
      stopOrder: stop.stopOrder,
      city: stop.city,
      landmark: stop.landmark,
      pickupInstructions: stop.pickupInstructions,
      cutoffMinutesBeforeStop: stop.cutoffMinutesBeforeStop,
      estimatedDurationOffsetMinutes: offsetMinutes,
      estimatedArrivalAt,
      arrivalEstimateNote:
        'Estimated stop arrival computed from scheduled trip departure plus route offset; actual arrival may vary with road conditions.',
      partners: partnersByStop.get(toIdString(stop._id)) || [],
    };
  });

  sendSuccess(res, 200, 'Food ordering options retrieved successfully.', {
    booking: {
      _id: booking._id,
      pnr: booking.pnr,
      bookingStatus: booking.bookingStatus,
      paymentStatus: booking.paymentStatus,
    },
    trip: {
      _id: trip._id,
      departureDate: trip.departureDate,
      departureTime: trip.departureTime,
      status: trip.status,
      foodPreorderEnabled: true,
    },
    foodPreorderEnabled: true,
    stops,
  });
});

// @desc    Create a passenger pay_at_pickup food pre-order
// @route   POST /api/food/orders
// @access  Private (Booking Owner)
const createPassengerFoodOrder = asyncHandler(async (req, res) => {
  const {
    bookingId,
    foodStopId,
    partnerId,
    items: rawItems,
    specialInstructions: rawInstructions,
    idempotencyKey: rawIdempotencyKey,
    paymentMethod: rawPaymentMethod,
  } = req.body || {};

  if (typeof rawIdempotencyKey !== 'string' || !rawIdempotencyKey.trim()) {
    throw new AppError('idempotencyKey is required.', 400);
  }
  const idempotencyKey = rawIdempotencyKey.trim();
  if (idempotencyKey.length > 128) {
    throw new AppError('idempotencyKey cannot exceed 128 characters.', 400);
  }

  requireValidObjectId(bookingId, 'bookingId');
  requireValidObjectId(foodStopId, 'foodStopId');
  requireValidObjectId(partnerId, 'partnerId');

  if (rawPaymentMethod !== undefined && rawPaymentMethod !== 'pay_at_pickup') {
    throw new AppError('Only pay_at_pickup payment method is supported for food pre-orders.', 400);
  }

  if (rawInstructions !== undefined && typeof rawInstructions !== 'string') {
    throw new AppError('specialInstructions must be a string.', 400);
  }
  const specialInstructions = typeof rawInstructions === 'string' ? rawInstructions.trim() : '';
  if (specialInstructions.length > 200) {
    throw new AppError('specialInstructions cannot exceed 200 characters.', 400);
  }

  const normalizedItems = normalizeOrderItemsInput(rawItems);
  const requestSignature = buildFoodOrderSignature({
    bookingId,
    foodStopId,
    partnerId,
    items: normalizedItems,
    specialInstructions,
  });

  // 1. Pre-check idempotency scoped strictly to authenticated user
  const existingOrder = await FoodOrder.findOne({
    userId: req.user._id,
    idempotencyKey,
  });

  if (existingOrder) {
    const existingSignature = buildFoodOrderSignature({
      bookingId: existingOrder.bookingId,
      foodStopId: existingOrder.foodStopId,
      partnerId: existingOrder.partnerId,
      items: existingOrder.items,
      specialInstructions: existingOrder.specialInstructions,
    });
    if (existingSignature !== requestSignature) {
      throw new AppError(
        'This idempotencyKey has already been used for a different food order payload.',
        409
      );
    }
    return sendSuccess(res, 200, 'Food order already created for this idempotency key.', {
      order: existingOrder,
      idempotentReplay: true,
    });
  }

  // 2. Validate booking & trip eligibility
  const { booking, trip, departureMoment } = await loadEligibleBookingAndTrip(
    bookingId,
    req.user._id,
    { requireFoodEnabled: true }
  );

  const enabledStopSet = new Set((trip.enabledFoodStopIds || []).map(toIdString));
  if (!enabledStopSet.has(toIdString(foodStopId))) {
    throw new AppError('Selected food stop is not enabled for this trip.', 409);
  }

  // 3. Validate FoodStop
  const foodStop = await FoodStop.findById(foodStopId);
  if (!foodStop) {
    throw new AppError('Food stop not found.', 404);
  }
  if (!foodStop.isActive) {
    throw new AppError('Selected food stop is no longer active.', 409);
  }
  if (!sameId(foodStop.routeId, trip.routeId)) {
    throw new AppError('Selected food stop does not belong to this trip route.', 409);
  }

  // 4. Validate FoodPartner
  const partner = await FoodPartner.findById(partnerId);
  if (!partner) {
    throw new AppError('Food partner not found.', 404);
  }
  if (!sameId(partner.foodStopId, foodStop._id)) {
    throw new AppError('Selected food partner does not operate at the chosen stop.', 409);
  }
  if (partner.operatorId && !sameId(partner.operatorId, trip.operatorId)) {
    throw new AppError('Selected food partner is not available for this operator trip.', 409);
  }
  if (!partner.isActive || !partner.isAcceptingOrders) {
    throw new AppError('Selected food partner is currently not accepting orders.', 409);
  }

  // 5. Cutoff enforcement
  const timing = computeStopTiming({ departureMoment, foodStop, partner });
  if (!timing.isOrderWindowOpen) {
    throw new AppError('Food order cutoff time has passed for this stop.', 409);
  }

  // 6. Validate MenuItems & compute server-side pricing cleanly
  const requestedMenuIds = normalizedItems.map((line) => line.menuItemId);
  const menuItemDocs = await FoodMenuItem.find({
    _id: { $in: requestedMenuIds },
    partnerId: partner._id,
  });

  const menuById = new Map((menuItemDocs || []).map((doc) => [toIdString(doc._id), doc]));
  let totalAmount = 0;
  const pricedItems = [];

  for (const line of normalizedItems) {
    const menuDoc = menuById.get(line.menuItemId);
    if (!menuDoc || !sameId(menuDoc.partnerId, partner._id)) {
      throw new AppError('One or more selected menu items were not found for this partner.', 400);
    }
    if (!menuDoc.isActive || !menuDoc.isAvailable) {
      throw new AppError(`Menu item "${menuDoc.name}" is currently unavailable.`, 409);
    }

    const maxQty = Number(menuDoc.maxQuantityPerOrder || 20);
    if (line.quantity > maxQty) {
      throw new AppError(
        `Quantity for "${menuDoc.name}" exceeds the maximum allowed (${maxQty}).`,
        400
      );
    }

    const unitPrice = Math.round(Number(menuDoc.price) * 100) / 100;
    const lineTotal = Math.round(unitPrice * line.quantity * 100) / 100;
    totalAmount = Math.round((totalAmount + lineTotal) * 100) / 100;

    pricedItems.push({
      menuItemId: menuDoc._id,
      itemName: menuDoc.name,
      unitPrice,
      quantity: line.quantity,
      lineTotal,
    });
  }

  // 7. Re-check cutoff immediately before persistence to shrink timing race window
  if (Date.now() >= timing.cutoffAt.getTime()) {
    throw new AppError('Food order cutoff time has passed for this stop.', 409);
  }

  const pickupStopSnapshot = {
    stopName: foodStop.stopName,
    city: foodStop.city || '',
    landmark: foodStop.landmark || '',
    pickupInstructions: foodStop.pickupInstructions || '',
  };

  let createdOrder;
  try {
    createdOrder = await FoodOrder.create({
      bookingId: booking._id,
      userId: req.user._id,
      tripId: trip._id,
      operatorId: trip.operatorId,
      foodStopId: foodStop._id,
      partnerId: partner._id,
      pickupStopSnapshot,
      items: pricedItems,
      totalAmount,
      status: 'pending',
      paymentMethod: 'pay_at_pickup',
      paymentStatus: 'unpaid',
      specialInstructions,
      cutoffAt: timing.cutoffAt,
      idempotencyKey,
      statusHistory: [
        {
          status: 'pending',
          changedAt: new Date(),
          changedBy: req.user._id,
          changedByRole: req.user.role || 'customer',
          reason: 'Food pre-order placed by passenger (pay at pickup).',
        },
      ],
    });
  } catch (err) {
    const isDuplicateKey = err && (err.code === 11000 || err?.cause?.code === 11000);
    if (!isDuplicateKey) {
      throw err;
    }

    const racedOrder = await FoodOrder.findOne({
      userId: req.user._id,
      idempotencyKey,
    });
    if (!racedOrder) {
      throw err;
    }

    const racedSignature = buildFoodOrderSignature({
      bookingId: racedOrder.bookingId,
      foodStopId: racedOrder.foodStopId,
      partnerId: racedOrder.partnerId,
      items: racedOrder.items,
      specialInstructions: racedOrder.specialInstructions,
    });
    if (racedSignature !== requestSignature) {
      throw new AppError(
        'This idempotencyKey has already been used for a different food order payload.',
        409
      );
    }

    return sendSuccess(res, 200, 'Food order already created for this idempotency key.', {
      order: racedOrder,
      idempotentReplay: true,
    });
  }

  // Post-creation race guard: if booking or trip was cancelled concurrently after pre-check
  // (and before/after sync scanned FoodOrder), atomically cancel and never return an active order.
  const [freshBooking, freshTrip] = await Promise.all([
    Booking.findById(booking._id),
    Trip.findById(trip._id),
  ]);

  const bookingNowCancelled = Boolean(
    freshBooking &&
      (freshBooking.cancellation?.isCancelled || freshBooking.bookingStatus === 'cancelled')
  );
  const tripNowCancelled = Boolean(freshTrip && freshTrip.status === 'cancelled');

  if (!freshBooking || !freshTrip || bookingNowCancelled || tripNowCancelled) {
    const cancelSource = tripNowCancelled ? 'trip_cancelled' : 'booking_cancelled';
    const sourceRefId = tripNowCancelled ? trip._id : booking._id;
    const raceReason =
      tripNowCancelled
        ? 'Parent trip was cancelled concurrently while food order was being created.'
        : freshBooking?.cancellation?.cancellationReason ||
          'Parent booking was cancelled concurrently while food order was being created.';

    await cancelSingleOrderAtomically({
      order: createdOrder,
      scopeType: cancelSource,
      sourceRefId,
      reason: raceReason,
      req,
    });

    throw new AppError(
      'Food pre-order could not be completed because the parent booking or trip was cancelled concurrently.',
      409
    );
  }

  await logAuditAction({
    req,
    action: 'FOOD_ORDER_CREATE',
    entityType: 'FoodOrder',
    entityId: createdOrder._id,
    details: {
      orderCode: createdOrder.orderCode,
      bookingId: toIdString(booking._id),
      tripId: toIdString(trip._id),
      foodStopId: toIdString(foodStop._id),
      partnerId: toIdString(partner._id),
      totalAmount: createdOrder.totalAmount,
      paymentMethod: 'pay_at_pickup',
    },
  });

  sendSuccess(res, 201, 'Food order created successfully.', {
    order: createdOrder,
    idempotentReplay: false,
  });
});

// @desc    List authenticated passenger's food orders (paginated)
// @route   GET /api/food/orders/my-orders
// @access  Private (Order Owner)
const listMyFoodOrders = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 10 });
  const filter = { userId: req.user._id };

  if (req.query.bookingId !== undefined && req.query.bookingId !== '') {
    requireValidObjectId(req.query.bookingId, 'bookingId');
    filter.bookingId = req.query.bookingId;
  }

  if (req.query.status !== undefined && req.query.status !== '') {
    if (!FOOD_ORDER_STATUSES.includes(req.query.status)) {
      throw new AppError(
        `Invalid status filter. Allowed values: ${FOOD_ORDER_STATUSES.join(', ')}.`,
        400
      );
    }
    filter.status = req.query.status;
  }

  const [orders, total] = await Promise.all([
    FoodOrder.find(filter)
      .populate('bookingId', 'pnr bookingStatus paymentStatus')
      .populate('tripId', 'departureDate departureTime status')
      .populate('foodStopId', 'stopName city stopOrder')
      .populate('partnerId', 'name contactPhone')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    FoodOrder.countDocuments(filter),
  ]);

  sendSuccess(res, 200, 'Food orders retrieved successfully.', {
    orders,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    },
  });
});

// @desc    Get single food order owned by authenticated passenger
// @route   GET /api/food/orders/:orderId
// @access  Private (Order Owner)
const getMyFoodOrderById = asyncHandler(async (req, res) => {
  requireValidObjectId(req.params.orderId, 'order ID');

  const order = await FoodOrder.findById(req.params.orderId)
    .populate('bookingId', 'pnr bookingStatus paymentStatus cancellation')
    .populate('tripId', 'departureDate departureTime status')
    .populate('foodStopId', 'stopName city stopOrder landmark pickupInstructions')
    .populate('partnerId', 'name contactPhone operatingHours');

  if (!order || !sameId(order.userId, req.user._id)) {
    throw new AppError('Food order not found.', 404);
  }

  const isBookingCancelled = Boolean(
    order.bookingId?.bookingStatus === 'cancelled' || order.bookingId?.cancellation?.isCancelled
  );
  const isTripCancelled = order.tripId?.status === 'cancelled';

  if (SYNC_CANCELLABLE_STATUSES.includes(order.status) && (isBookingCancelled || isTripCancelled)) {
    // Bounded single-parent check; passenger reads must never trigger an unbounded global sweep.
    await reconcileActiveFoodOrdersForCancelledParents({
      bookingId: order.bookingId?._id || null,
      tripId: order.tripId?._id || null,
      partnerIds: order.partnerId ? [toIdString(order.partnerId)] : [],
      batchSize: 50,
      req,
    });
    let refreshedOrder = await FoodOrder.findById(req.params.orderId)
      .populate('bookingId', 'pnr bookingStatus paymentStatus cancellation')
      .populate('tripId', 'departureDate departureTime status')
      .populate('foodStopId', 'stopName city stopOrder landmark pickupInstructions')
      .populate('partnerId', 'name contactPhone operatingHours');

    if (refreshedOrder && SYNC_CANCELLABLE_STATUSES.includes(refreshedOrder.status)) {
      await cancelSingleOrderAtomically({
        order: refreshedOrder,
        scopeType: isBookingCancelled ? 'booking_cancelled' : 'trip_cancelled',
        sourceRefId: isBookingCancelled ? order.bookingId?._id : order.tripId?._id,
        reason: isBookingCancelled
          ? order.bookingId?.cancellation?.cancellationReason || ''
          : 'Reconciled against cancelled trip',
        req,
      });
      refreshedOrder = await FoodOrder.findById(req.params.orderId)
        .populate('bookingId', 'pnr bookingStatus paymentStatus cancellation')
        .populate('tripId', 'departureDate departureTime status')
        .populate('foodStopId', 'stopName city stopOrder landmark pickupInstructions')
        .populate('partnerId', 'name contactPhone operatingHours');
    }

    return sendSuccess(res, 200, 'Food order retrieved successfully.', {
      order: refreshedOrder || order,
    });
  }

  sendSuccess(res, 200, 'Food order retrieved successfully.', { order });
});

// ──────────────────────────────────────────────────────────────────────────────
// Phase 2B.4 — Food Order Lifecycle, Partner Operations, & Pay-at-Pickup Recording
// ──────────────────────────────────────────────────────────────────────────────

const PARTNER_STATUS_TRANSITIONS = Object.freeze({
  pending: ['accepted', 'rejected'],
  accepted: ['preparing'],
  preparing: ['ready_for_pickup'],
  ready_for_pickup: ['picked_up'],
});

const TERMINAL_FOOD_ORDER_STATUSES = ['rejected', 'cancelled', 'picked_up'];

const validateFoodOrderStatusTransition = (currentStatus, targetStatus) => {
  if (typeof targetStatus !== 'string' || !FOOD_ORDER_STATUSES.includes(targetStatus)) {
    throw new AppError(
      `Invalid target status. Allowed values: ${FOOD_ORDER_STATUSES.join(', ')}.`,
      400
    );
  }
  if (TERMINAL_FOOD_ORDER_STATUSES.includes(currentStatus)) {
    throw new AppError(
      `Cannot transition food order because it is already in terminal state "${currentStatus}".`,
      409
    );
  }
  const allowedTargets = PARTNER_STATUS_TRANSITIONS[currentStatus] || [];
  if (!allowedTargets.includes(targetStatus)) {
    throw new AppError(
      `Invalid status transition from "${currentStatus}" to "${targetStatus}".`,
      409
    );
  }
};

const parseOptionalReason = (rawReason) => {
  if (rawReason === undefined || rawReason === null) return '';
  if (typeof rawReason !== 'string') {
    throw new AppError('reason must be a string.', 400);
  }
  const trimmed = rawReason.trim();
  if (trimmed.length > 200) {
    throw new AppError('reason cannot exceed 200 characters.', 400);
  }
  return trimmed;
};

const assertPartnerOrderAccess = async (req, orderId) => {
  requireValidObjectId(orderId, 'order ID');

  const order = await FoodOrder.findById(orderId);
  if (!order) {
    throw new AppError('Food order not found.', 404);
  }

  const partner = await FoodPartner.findById(order.partnerId);
  if (!partner) {
    throw new AppError('Food order not found.', 404);
  }

  if (req.user.role === 'admin') {
    return { order, partner };
  }

  if (req.user.role === 'operator') {
    if (!partner.operatorId || !sameId(partner.operatorId, req.operatorCompanyId)) {
      throw new AppError('Food order not found.', 404);
    }
    return { order, partner };
  }

  throw new AppError('You do not have permission to manage food orders.', 403);
};

// @desc    List food orders for admin (all/filtered) or operator (owned partners only)
// @route   GET /api/food/orders
// @access  Private (Admin or Operator)
const listPartnerFoodOrders = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 20 });
  const query = {};

  let operatorScopedPartnerIds = null;
  if (req.user.role === 'operator') {
    const ownedPartners = await FoodPartner.find({
      operatorId: req.operatorCompanyId,
    }).select('_id');
    const ownedPartnerIds = (ownedPartners || []).map((p) => toIdString(p._id)).filter(Boolean);
    operatorScopedPartnerIds = ownedPartnerIds;
    const ownedSet = new Set(ownedPartnerIds);

    if (req.query.partnerId !== undefined && req.query.partnerId !== '') {
      requireValidObjectId(req.query.partnerId, 'partnerId');
      if (!ownedSet.has(toIdString(req.query.partnerId))) {
        throw new AppError('Food partner not found.', 404);
      }
      query.partnerId = req.query.partnerId;
    } else {
      if (ownedPartnerIds.length === 0) {
        return sendSuccess(res, 200, 'Food orders retrieved successfully.', {
          orders: [],
          pagination: { total: 0, page, limit, totalPages: 1 },
        });
      }
      query.partnerId = { $in: ownedPartnerIds };
    }
  } else {
    let scopedPartnerIds = null;
    if (req.query.operatorId !== undefined && req.query.operatorId !== '') {
      const partnerFilter =
        req.query.operatorId === 'platform' || req.query.operatorId === 'null'
          ? { operatorId: null }
          : { operatorId: requireValidObjectId(req.query.operatorId, 'operatorId') };
      const matchedPartners = await FoodPartner.find(partnerFilter).select('_id');
      scopedPartnerIds = (matchedPartners || []).map((p) => toIdString(p._id)).filter(Boolean);
    }

    if (req.query.partnerId !== undefined && req.query.partnerId !== '') {
      requireValidObjectId(req.query.partnerId, 'partnerId');
      const requestedPartnerId = toIdString(req.query.partnerId);
      if (scopedPartnerIds !== null && !scopedPartnerIds.includes(requestedPartnerId)) {
        return sendSuccess(res, 200, 'Food orders retrieved successfully.', {
          orders: [],
          pagination: { total: 0, page, limit, totalPages: 1 },
        });
      }
      query.partnerId = req.query.partnerId;
    } else if (scopedPartnerIds !== null) {
      if (scopedPartnerIds.length === 0) {
        return sendSuccess(res, 200, 'Food orders retrieved successfully.', {
          orders: [],
          pagination: { total: 0, page, limit, totalPages: 1 },
        });
      }
      query.partnerId = { $in: scopedPartnerIds };
    }
  }

  if (req.query.status !== undefined && req.query.status !== '') {
    if (!FOOD_ORDER_STATUSES.includes(req.query.status)) {
      throw new AppError(
        `Invalid status filter. Allowed values: ${FOOD_ORDER_STATUSES.join(', ')}.`,
        400
      );
    }
    query.status = req.query.status;
  }

  if (req.query.tripId !== undefined && req.query.tripId !== '') {
    requireValidObjectId(req.query.tripId, 'tripId');
    query.tripId = req.query.tripId;
  }

  if (req.query.date !== undefined && req.query.date !== '') {
    const dateRange = getUTCDayRange(req.query.date);
    if (!dateRange) {
      throw new AppError('date must use YYYY-MM-DD format.', 400);
    }
    query.createdAt = { $gte: dateRange.start, $lte: dateRange.end };
  }

  const [orders, total] = await Promise.all([
    FoodOrder.find(query)
      .populate(
        'bookingId',
        'pnr bookingStatus paymentStatus cancellation.isCancelled cancellation.cancellationReason'
      )
      .populate('tripId', 'departureDate departureTime status routeId')
      .populate('foodStopId', 'stopName city stopOrder')
      .populate('partnerId', 'name operatorId contactPhone')
      .populate('userId', 'name phone')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    FoodOrder.countDocuments(query),
  ]);

  const staleOrdersOnCancelledParents = (orders || []).filter(
    (ord) =>
      ord &&
      SYNC_CANCELLABLE_STATUSES.includes(ord.status) &&
      (ord.bookingId?.bookingStatus === 'cancelled' ||
        ord.bookingId?.cancellation?.isCancelled ||
        ord.tripId?.status === 'cancelled')
  );

  let finalOrders = orders;
  if (staleOrdersOnCancelledParents.length > 0) {
    const partnerScope =
      req.user.role === 'operator' ? operatorScopedPartnerIds || [] : null;
    const targetTripIds = new Set();
    const targetBookingIds = new Set();

    for (const staleOrder of staleOrdersOnCancelledParents) {
      const tripCancelled = staleOrder.tripId?.status === 'cancelled';
      const bookingCancelled = Boolean(
        staleOrder.bookingId?.bookingStatus === 'cancelled' ||
          staleOrder.bookingId?.cancellation?.isCancelled
      );
      if (tripCancelled && toIdString(staleOrder.tripId)) {
        targetTripIds.add(toIdString(staleOrder.tripId));
      } else if (bookingCancelled && toIdString(staleOrder.bookingId)) {
        targetBookingIds.add(toIdString(staleOrder.bookingId));
      }
    }

    const listingDeadlineMs = Date.now() + LISTING_RECONCILE_MAX_DURATION_MS;
    let remainingPageBudget = LISTING_RECONCILE_MAX_TOTAL_PAGES;
    let remainingOrderBudget = LISTING_RECONCILE_MAX_TOTAL_ORDERS;
    let listingAggregateBudgetExhausted = false;
    const sweptParentScopes = new Set();
    const failedParentScopes = new Set();

    const runBoundedParentListingSweep = async (scopeParams, scopeKey) => {
      const remainingMs = listingDeadlineMs - Date.now();
      if (remainingMs <= 0 || remainingPageBudget <= 0 || remainingOrderBudget <= 0) {
        listingAggregateBudgetExhausted = true;
        return;
      }

      const sweepRes = await orchestrateCancelledParentReconciliation({
        ...scopeParams,
        partnerIds: partnerScope,
        batchSize: Math.min(MAX_RECONCILE_BATCH_SIZE, remainingOrderBudget),
        maxPages: Math.min(LISTING_RECONCILE_MAX_PAGES_PER_PARENT, remainingPageBudget),
        maxDurationMs: remainingMs,
        req,
      });

      sweptParentScopes.add(scopeKey);
      remainingPageBudget -= Math.max(1, Number(sweepRes.pagesExecuted || 0));
      remainingOrderBudget -= Number(sweepRes.processedCount || 0);
      if (Number(sweepRes.failedCount || 0) > 0 || sweepRes.hadFailureInSweep) {
        failedParentScopes.add(scopeKey);
      }
      if (sweepRes.timeBudgetExhausted || remainingPageBudget <= 0 || remainingOrderBudget <= 0) {
        listingAggregateBudgetExhausted = true;
      }
    };

    for (const staleTripId of targetTripIds) {
      if (listingAggregateBudgetExhausted) break;
      await runBoundedParentListingSweep({ tripId: staleTripId }, `trip:${staleTripId}`);
    }

    for (const staleBookingId of targetBookingIds) {
      if (listingAggregateBudgetExhausted) break;
      await runBoundedParentListingSweep({ bookingId: staleBookingId }, `booking:${staleBookingId}`);
    }

    finalOrders = await FoodOrder.find(query)
      .populate(
        'bookingId',
        'pnr bookingStatus paymentStatus cancellation.isCancelled cancellation.cancellationReason'
      )
      .populate('tripId', 'departureDate departureTime status routeId')
      .populate('foodStopId', 'stopName city stopOrder')
      .populate('partnerId', 'name operatorId contactPhone')
      .populate('userId', 'name phone')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit);

    // Direct single-order fallback ONLY for swept parents whose per-parent page budget was insufficient,
    // never bypassing aggregate request budget or hiding orders from failed/unswept parents.
    const remainingDisplayedStale = (finalOrders || []).filter(
      (ord) =>
        ord &&
        SYNC_CANCELLABLE_STATUSES.includes(ord.status) &&
        (ord.bookingId?.bookingStatus === 'cancelled' ||
          ord.bookingId?.cancellation?.isCancelled ||
          ord.tripId?.status === 'cancelled')
    );

    if (
      remainingDisplayedStale.length > 0 &&
      !listingAggregateBudgetExhausted &&
      Date.now() < listingDeadlineMs &&
      remainingOrderBudget > 0
    ) {
      const allowedPartnerSet =
        partnerScope !== null ? new Set(partnerScope.map(toIdString)) : null;
      let fallbackExecuted = false;
      for (const staleOrd of remainingDisplayedStale) {
        if (Date.now() >= listingDeadlineMs || remainingOrderBudget <= 0) break;
        if (allowedPartnerSet && !allowedPartnerSet.has(toIdString(staleOrd.partnerId))) {
          continue;
        }
        const tripCancelled = staleOrd.tripId?.status === 'cancelled';
        const bookingCancelled = Boolean(
          staleOrd.bookingId?.bookingStatus === 'cancelled' ||
            staleOrd.bookingId?.cancellation?.isCancelled
        );
        const parentKey = tripCancelled
          ? `trip:${toIdString(staleOrd.tripId)}`
          : `booking:${toIdString(staleOrd.bookingId)}`;

        if (!sweptParentScopes.has(parentKey) || failedParentScopes.has(parentKey)) {
          continue;
        }

        remainingOrderBudget -= 1;
        fallbackExecuted = true;
        await cancelSingleOrderAtomically({
          order: staleOrd,
          scopeType: bookingCancelled ? 'booking_cancelled' : 'trip_cancelled',
          sourceRefId: bookingCancelled
            ? staleOrd.bookingId?._id || staleOrd.bookingId
            : staleOrd.tripId?._id || staleOrd.tripId,
          reason: bookingCancelled
            ? staleOrd.bookingId?.cancellation?.cancellationReason || ''
            : 'Reconciled against cancelled trip',
          req,
        });
      }

      if (fallbackExecuted) {
        finalOrders = await FoodOrder.find(query)
          .populate(
            'bookingId',
            'pnr bookingStatus paymentStatus cancellation.isCancelled cancellation.cancellationReason'
          )
          .populate('tripId', 'departureDate departureTime status routeId')
          .populate('foodStopId', 'stopName city stopOrder')
          .populate('partnerId', 'name operatorId contactPhone')
          .populate('userId', 'name phone')
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit);
      }
    }
  }

  sendSuccess(res, 200, 'Food orders retrieved successfully.', {
    orders: finalOrders,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    },
  });
});

const assertActiveParentForFoodOrder = async (order, req, partner = null) => {
  const [booking, trip] = await Promise.all([
    Booking.findById(toIdString(order.bookingId)),
    Trip.findById(toIdString(order.tripId)),
  ]);

  if (!booking || !trip) {
    throw new AppError(
      'Associated booking or trip could not be verified for this food order.',
      409
    );
  }

  const bookingCancelled = Boolean(
    booking.cancellation?.isCancelled || booking.bookingStatus === 'cancelled'
  );
  const tripCancelled = trip.status === 'cancelled';

  if (bookingCancelled || tripCancelled) {
    if (SYNC_CANCELLABLE_STATUSES.includes(order.status)) {
      const scopedPartnerIds =
        req.user?.role === 'operator'
          ? [toIdString(partner?._id || order.partnerId)].filter(Boolean)
          : null;
      await (tripCancelled
        ? syncFoodOrdersForTripCancellation({
            trip,
            partnerIds: scopedPartnerIds,
            req,
            reason: 'Reconciled on blocked partner food order progression',
          })
        : syncFoodOrdersForBookingCancellation({
            booking,
            cancellation: null,
            partnerIds: scopedPartnerIds,
            req,
          }));
    }
    throw new AppError(
      tripCancelled
        ? 'Cannot modify or settle food order because the parent bus trip has been cancelled.'
        : 'Cannot modify or settle food order because the parent bus booking has been cancelled.',
      409
    );
  }

  return { booking, trip };
};

// @desc    Transition a food order status through allowed partner lifecycle steps
// @route   PATCH /api/food/orders/:orderId/status
// @access  Private (Admin or Owning Partner Operator)
const updatePartnerFoodOrderStatus = asyncHandler(async (req, res) => {
  const targetStatus =
    typeof req.body?.status === 'string' ? req.body.status.trim() : req.body?.status;
  if (!targetStatus) {
    throw new AppError('Target status is required.', 400);
  }
  const reason = parseOptionalReason(req.body?.reason);

  const { order, partner } = await assertPartnerOrderAccess(req, req.params.orderId);
  const currentStatus = order.status;

  validateFoodOrderStatusTransition(currentStatus, targetStatus);
  await assertActiveParentForFoodOrder(order, req, partner);

  if (
    targetStatus === 'picked_up' &&
    !['paid_at_pickup', 'waived'].includes(order.paymentStatus)
  ) {
    throw new AppError(
      'Cannot mark food order as picked_up while payment is unpaid. Record payment or authorize a payment waiver first.',
      409
    );
  }

  const atomicFilter = {
    _id: order._id,
    partnerId: partner._id,
    status: currentStatus,
    ...(targetStatus === 'picked_up'
      ? { paymentStatus: { $in: ['paid_at_pickup', 'waived'] } }
      : {}),
  };

  const updatedOrder = await FoodOrder.findOneAndUpdate(
    atomicFilter,
    {
      $set: { status: targetStatus },
      $push: {
        statusHistory: {
          status: targetStatus,
          changedAt: new Date(),
          changedBy: req.user._id,
          changedByRole: req.user.role,
          reason,
        },
      },
    },
    { new: true }
  );

  if (!updatedOrder) {
    throw new AppError('Food order status changed concurrently; please refresh and retry.', 409);
  }

  await logAuditAction({
    req,
    action: 'FOOD_ORDER_STATUS_UPDATE',
    entityType: 'FoodOrder',
    entityId: updatedOrder._id,
    details: {
      orderCode: updatedOrder.orderCode,
      partnerId: toIdString(partner._id),
      fromStatus: currentStatus,
      toStatus: targetStatus,
      reason,
    },
  });

  sendSuccess(res, 200, `Food order status updated to "${targetStatus}".`, {
    order: updatedOrder,
  });
});

// @desc    Cancel own eligible food order before effective stop cutoff
// @route   POST /api/food/orders/:orderId/cancel
// @access  Private (Order & Booking Owner)
const cancelMyFoodOrder = asyncHandler(async (req, res) => {
  requireValidObjectId(req.params.orderId, 'order ID');
  const reason = parseOptionalReason(req.body?.reason);

  const order = await FoodOrder.findById(req.params.orderId);
  if (!order || !sameId(order.userId, req.user._id)) {
    throw new AppError('Food order not found.', 404);
  }

  const booking = await Booking.findById(order.bookingId);
  if (!booking || !sameId(booking.userId, req.user._id)) {
    throw new AppError('Booking not found.', 404);
  }

  if (order.status === 'cancelled') {
    throw new AppError('Food order is already cancelled.', 409);
  }
  if (TERMINAL_FOOD_ORDER_STATUSES.includes(order.status)) {
    throw new AppError(
      `Cannot cancel a food order that is already in terminal state "${order.status}".`,
      409
    );
  }
  if (order.status !== 'pending' && order.status !== 'accepted') {
    throw new AppError(
      `Food order cannot be cancelled once status is "${order.status}".`,
      409
    );
  }

  const [trip, foodStop, partner] = await Promise.all([
    Trip.findById(order.tripId),
    FoodStop.findById(order.foodStopId),
    FoodPartner.findById(order.partnerId),
  ]);

  if (!trip || !foodStop || !partner) {
    throw new AppError('Unable to verify stop cutoff timing for this food order.', 409);
  }

  const departureMoment = combineDepartureDateTime(trip.departureDate, trip.departureTime);
  if (!departureMoment || Number.isNaN(departureMoment.getTime())) {
    throw new AppError('Trip schedule is invalid for food cutoff calculation.', 409);
  }

  const timing = computeStopTiming({ departureMoment, foodStop, partner });
  if (!timing.isOrderWindowOpen) {
    throw new AppError('Food order cancellation cutoff time has passed for this stop.', 409);
  }

  const effectiveReason = reason || 'Cancelled by passenger before cutoff.';
  const updatedOrder = await FoodOrder.findOneAndUpdate(
    { _id: order._id, userId: req.user._id, status: order.status },
    {
      $set: {
        status: 'cancelled',
        cancellationSource: 'passenger',
        cancellationSourceRefId: order._id,
      },
      $push: {
        statusHistory: {
          status: 'cancelled',
          changedAt: new Date(),
          changedBy: req.user._id,
          changedByRole: req.user.role || 'customer',
          reason: effectiveReason,
        },
      },
    },
    { new: true }
  );

  if (!updatedOrder) {
    throw new AppError('Food order could not be cancelled because its status changed concurrently.', 409);
  }

  await logAuditAction({
    req,
    action: 'FOOD_ORDER_CANCEL',
    entityType: 'FoodOrder',
    entityId: updatedOrder._id,
    details: {
      orderCode: updatedOrder.orderCode,
      bookingId: toIdString(order.bookingId),
      fromStatus: order.status,
      toStatus: 'cancelled',
      reason: effectiveReason,
    },
  });

  sendSuccess(res, 200, 'Food order cancelled successfully.', { order: updatedOrder });
});

// @desc    Record pay-at-pickup settlement for an order in ready_for_pickup status
// @route   POST /api/food/orders/:orderId/payment
// @access  Private (Admin or Owning Partner Operator)
const recordFoodOrderPickupPayment = asyncHandler(async (req, res) => {
  const { order, partner } = await assertPartnerOrderAccess(req, req.params.orderId);
  await assertActiveParentForFoodOrder(order, req, partner);

  if (order.paymentStatus === 'paid_at_pickup') {
    return sendSuccess(res, 200, 'Payment at pickup has already been recorded for this food order.', {
      order,
      alreadyPaid: true,
    });
  }

  if (order.status === 'picked_up') {
    throw new AppError(
      'Cannot record pay-at-pickup payment after the order has been marked picked_up; payment must be recorded while the order is in ready_for_pickup status.',
      409
    );
  }

  if (order.status !== 'ready_for_pickup') {
    throw new AppError(
      'Payment at pickup can only be recorded when the food order is in ready_for_pickup status.',
      409
    );
  }

  if (order.paymentMethod !== 'pay_at_pickup') {
    throw new AppError('Only pay_at_pickup payment method is supported.', 409);
  }

  if (order.paymentStatus !== 'unpaid') {
    throw new AppError(
      `Payment status "${order.paymentStatus}" cannot be updated to paid_at_pickup.`,
      409
    );
  }

  const paidAt = new Date();
  const updatedOrder = await FoodOrder.findOneAndUpdate(
    {
      _id: order._id,
      partnerId: partner._id,
      status: 'ready_for_pickup',
      paymentMethod: 'pay_at_pickup',
      paymentStatus: 'unpaid',
    },
    {
      $set: {
        paymentStatus: 'paid_at_pickup',
        paidAt,
        paidBy: req.user._id,
      },
    },
    { new: true }
  );

  if (!updatedOrder) {
    const latestOrder = await FoodOrder.findById(order._id);
    if (latestOrder?.paymentStatus === 'paid_at_pickup') {
      return sendSuccess(res, 200, 'Payment at pickup has already been recorded for this food order.', {
        order: latestOrder,
        alreadyPaid: true,
      });
    }
    throw new AppError('Food order state changed concurrently; payment could not be recorded.', 409);
  }

  await logAuditAction({
    req,
    action: 'FOOD_ORDER_PAYMENT_RECORD',
    entityType: 'FoodOrder',
    entityId: updatedOrder._id,
    details: {
      orderCode: updatedOrder.orderCode,
      partnerId: toIdString(partner._id),
      paymentMethod: 'pay_at_pickup',
      fromPaymentStatus: 'unpaid',
      toPaymentStatus: 'paid_at_pickup',
      paidAt,
      paidBy: toIdString(req.user._id),
      totalAmount: updatedOrder.totalAmount,
    },
  });

  sendSuccess(res, 200, 'Food order payment at pickup recorded successfully.', {
    order: updatedOrder,
    alreadyPaid: false,
  });
});

// @desc    Waive pay-at-pickup settlement for an authorized order in ready_for_pickup status
// @route   POST /api/food/orders/:orderId/payment/waive
// @access  Private (Admin or Owning Partner Operator)
const waiveFoodOrderPickupPayment = asyncHandler(async (req, res) => {
  const { order, partner } = await assertPartnerOrderAccess(req, req.params.orderId);

  const rawReason = req.body?.reason;
  if (typeof rawReason !== 'string' || rawReason.trim().length < 3) {
    throw new AppError('A waiver reason of at least 3 characters is required.', 400);
  }
  const reason = rawReason.trim();
  if (reason.length > 200) {
    throw new AppError('Waiver reason cannot exceed 200 characters.', 400);
  }

  await assertActiveParentForFoodOrder(order, req, partner);

  if (order.paymentStatus === 'waived') {
    return sendSuccess(res, 200, 'Payment has already been waived for this food order.', {
      order,
      alreadyWaived: true,
    });
  }

  if (order.paymentStatus === 'paid_at_pickup') {
    throw new AppError('Payment has already been collected and cannot be waived.', 409);
  }

  if (order.status !== 'ready_for_pickup') {
    throw new AppError(
      'Payment can only be waived when the food order is in ready_for_pickup status.',
      409
    );
  }

  if (order.paymentMethod !== 'pay_at_pickup') {
    throw new AppError('Only pay_at_pickup orders support payment waiver.', 409);
  }

  if (order.paymentStatus !== 'unpaid') {
    throw new AppError(
      `Payment status "${order.paymentStatus}" cannot be waived.`,
      409
    );
  }

  const waivedAt = new Date();
  const updatedOrder = await FoodOrder.findOneAndUpdate(
    {
      _id: order._id,
      partnerId: partner._id,
      status: 'ready_for_pickup',
      paymentMethod: 'pay_at_pickup',
      paymentStatus: 'unpaid',
    },
    {
      $set: {
        paymentStatus: 'waived',
        waivedAt,
        waivedBy: req.user._id,
        waivedReason: reason,
      },
    },
    { new: true }
  );

  if (!updatedOrder) {
    const latestOrder = await FoodOrder.findById(order._id);
    if (latestOrder?.paymentStatus === 'waived') {
      return sendSuccess(res, 200, 'Payment has already been waived for this food order.', {
        order: latestOrder,
        alreadyWaived: true,
      });
    }
    throw new AppError('Food order state changed concurrently; payment waiver failed.', 409);
  }

  await logAuditAction({
    req,
    action: 'FOOD_ORDER_PAYMENT_WAIVE',
    entityType: 'FoodOrder',
    entityId: updatedOrder._id,
    details: {
      orderCode: updatedOrder.orderCode,
      partnerId: toIdString(partner._id),
      fromPaymentStatus: 'unpaid',
      toPaymentStatus: 'waived',
      waivedAt,
      waivedBy: toIdString(req.user._id),
      waivedByRole: req.user.role,
      reason,
      totalAmount: updatedOrder.totalAmount,
    },
  });

  sendSuccess(res, 200, 'Food order payment waived successfully.', {
    order: updatedOrder,
    alreadyWaived: false,
  });
});

// @desc    Reconcile active FoodOrders belonging to already-cancelled bookings or trips
// @route   POST /api/food/orders/reconcile
// @access  Private (Admin platform-wide/scoped, Operator own company only)
const reconcileCancelledParentFoodOrders = asyncHandler(async (req, res) => {
  const { bookingId, tripId, batchSize, afterOrderId, maxPages, maxDurationMs, retryBeforeCursor } =
    req.body || {};
  let partnerIds = null;

  if (bookingId !== undefined && bookingId !== null && bookingId !== '') {
    requireValidObjectId(bookingId, 'bookingId');
  }
  if (tripId !== undefined && tripId !== null && tripId !== '') {
    requireValidObjectId(tripId, 'tripId');
  }
  if (afterOrderId !== undefined && afterOrderId !== null && afterOrderId !== '') {
    requireValidObjectId(afterOrderId, 'afterOrderId');
  }

  let parsedBatchSize;
  if (batchSize !== undefined && batchSize !== null && batchSize !== '') {
    const numBatch = Number(batchSize);
    if (!Number.isInteger(numBatch) || numBatch < 1 || numBatch > MAX_RECONCILE_BATCH_SIZE) {
      throw new AppError(
        `batchSize must be a whole integer between 1 and ${MAX_RECONCILE_BATCH_SIZE}.`,
        400
      );
    }
    parsedBatchSize = numBatch;
  }

  let parsedMaxPages;
  if (maxPages !== undefined && maxPages !== null && maxPages !== '') {
    const numPages = Number(maxPages);
    if (!Number.isInteger(numPages) || numPages < 1 || numPages > MAX_RECONCILE_MAX_PAGES) {
      throw new AppError(
        `maxPages must be a whole integer between 1 and ${MAX_RECONCILE_MAX_PAGES}.`,
        400
      );
    }
    parsedMaxPages = numPages;
  }

  let parsedMaxDurationMs;
  if (maxDurationMs !== undefined && maxDurationMs !== null && maxDurationMs !== '') {
    const numDuration = Number(maxDurationMs);
    if (
      !Number.isInteger(numDuration) ||
      numDuration < MIN_RECONCILE_MAX_DURATION_MS ||
      numDuration > MAX_RECONCILE_MAX_DURATION_MS
    ) {
      throw new AppError(
        `maxDurationMs must be a whole integer between ${MIN_RECONCILE_MAX_DURATION_MS} and ${MAX_RECONCILE_MAX_DURATION_MS}.`,
        400
      );
    }
    parsedMaxDurationMs = numDuration;
  }

  let parsedRetryBeforeCursor = false;
  if (retryBeforeCursor !== undefined && retryBeforeCursor !== null && retryBeforeCursor !== '') {
    if (typeof retryBeforeCursor === 'boolean') {
      parsedRetryBeforeCursor = retryBeforeCursor;
    } else if (retryBeforeCursor === 'true' || retryBeforeCursor === 'false') {
      parsedRetryBeforeCursor = retryBeforeCursor === 'true';
    } else {
      throw new AppError('retryBeforeCursor must be a boolean.', 400);
    }
  }

  if (req.user.role === 'operator') {
    if (bookingId) {
      const booking = await Booking.findById(bookingId);
      if (!booking) throw new AppError('Booking not found.', 404);
      await assertCanManageBooking(req.user, booking, req.operatorCompanyId);
    }
    if (tripId) {
      const trip = await Trip.findById(tripId);
      if (!trip) throw new AppError('Trip not found.', 404);
      await assertOperatorOwnsTrip(req.operatorCompanyId, trip);
    }

    const ownedPartners = await FoodPartner.find({
      operatorId: req.operatorCompanyId,
    }).select('_id');
    partnerIds = (ownedPartners || []).map((p) => toIdString(p._id)).filter(Boolean);
  }

  const reconciliation = await orchestrateCancelledParentReconciliation({
    bookingId: bookingId || null,
    tripId: tripId || null,
    partnerIds,
    batchSize: parsedBatchSize,
    afterOrderId: afterOrderId || null,
    maxPages: parsedMaxPages,
    maxDurationMs: parsedMaxDurationMs,
    retryBeforeCursor: parsedRetryBeforeCursor,
    req,
  });

  sendSuccess(res, 200, 'Food order cancellation reconciliation completed.', {
    reconciliation,
  });
});

module.exports = {
  listFoodStops,
  createFoodStop,
  updateFoodStop,
  deactivateFoodStop,
  listFoodPartners,
  createFoodPartner,
  updateFoodPartner,
  deactivateFoodPartner,
  listPartnerMenu,
  createMenuItem,
  updateMenuItem,
  deactivateMenuItem,
  getPassengerFoodOptions,
  createPassengerFoodOrder,
  listMyFoodOrders,
  getMyFoodOrderById,
  listPartnerFoodOrders,
  updatePartnerFoodOrderStatus,
  cancelMyFoodOrder,
  recordFoodOrderPickupPayment,
  waiveFoodOrderPickupPayment,
  reconcileCancelledParentFoodOrders,
  validateFoodOrderStatusTransition,
};
