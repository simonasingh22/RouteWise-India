const mongoose = require('mongoose');
const User = require('./User.model');
const Operator = require('../operators/Operator.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const { parsePagination, literalRegex, parseOptionalBoolean } = require('../../utils/queryValidation');

/**
 * @desc    Get user profile
 * @route   GET /api/users/profile
 * @access  Private
 */
const getProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).populate(
    'operatorId',
    'name contactEmail contactPhone logo rating totalRatings isActive cancellationPolicy'
  );
  sendSuccess(res, 200, 'Profile retrieved.', { user });
});

/**
 * @desc    Update user profile
 * @route   PATCH /api/users/profile
 * @access  Private
 */
const updateProfile = asyncHandler(async (req, res, next) => {
  const updates = {};

  if (req.body.name !== undefined) {
    if (typeof req.body.name !== 'string' || req.body.name.trim().length < 2) {
      return next(new AppError('Name must be at least 2 characters.', 400));
    }
    updates.name = req.body.name.trim();
  }

  if (req.body.phone !== undefined) {
    updates.phone = req.body.phone;
  }

  if (req.body.avatar !== undefined) {
    if (req.body.avatar === null || req.body.avatar === '') {
      updates.avatar = null;
    } else if (
      typeof req.body.avatar !== 'string' ||
      req.body.avatar.length > 500 ||
      !/^https?:\/\/\S+$/i.test(req.body.avatar.trim())
    ) {
      return next(new AppError('Avatar must be a valid HTTP(S) URL.', 400));
    } else {
      updates.avatar = req.body.avatar.trim();
    }
  }

  if (req.body.address !== undefined) {
    if (typeof req.body.address !== 'object' || req.body.address === null || Array.isArray(req.body.address)) {
      return next(new AppError('Address must be an object.', 400));
    }
    const allowedAddressFields = ['street', 'city', 'state', 'pincode'];
    const addressUpdates = {};
    for (const key of allowedAddressFields) {
      if (req.body.address[key] !== undefined) {
        if (typeof req.body.address[key] !== 'string' || req.body.address[key].length > 150) {
          return next(new AppError(`address.${key} must be a valid string.`, 400));
        }
        addressUpdates[key] = req.body.address[key].trim();
      }
    }
    updates.address = addressUpdates;
  }

  const updatedUser = await User.findByIdAndUpdate(req.user._id, updates, {
    new: true,
    runValidators: true,
  });

  sendSuccess(res, 200, 'Profile updated successfully.', { user: updatedUser });
});

/**
 * @desc    Get all users with search, role filter, pagination (Admin only)
 * @route   GET /api/users
 * @access  Private (Admin)
 */
const getAllUsers = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePagination(req.query, { defaultLimit: 10 });

  const query = {};

  if (req.query.role) {
    if (typeof req.query.role !== 'string' || !User.schema.path('role').enumValues.includes(req.query.role)) {
      throw new AppError('role is not supported.', 400);
    }
    query.role = req.query.role;
  }

  if (req.query.search) {
    const searchRegex = literalRegex(req.query.search);
    if (searchRegex) query.$or = [{ name: searchRegex }, { email: searchRegex }, { phone: searchRegex }];
  }

  if (req.query.isActive !== undefined) {
    query.isActive = parseOptionalBoolean(req.query.isActive, 'isActive');
  }

  const [users, total] = await Promise.all([
    User.find(query)
      .populate('operatorId', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    User.countDocuments(query),
  ]);

  sendSuccess(res, 200, 'Users retrieved successfully.', {
    users,
    pagination: {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
    },
  });
});

/**
 * @desc    Get single user details by ID (Admin only)
 * @route   GET /api/users/:id
 * @access  Private (Admin)
 */
const getUserById = asyncHandler(async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return next(new AppError('Invalid user identifier.', 400));
  }
  const user = await User.findById(req.params.id).populate('operatorId', 'name');
  if (!user) {
    return next(new AppError('User not found.', 404));
  }
  sendSuccess(res, 200, 'User details retrieved.', { user });
});

/**
 * @desc    Update user active/inactive status (Admin only)
 * @route   PATCH /api/users/:id/status
 * @access  Private (Admin)
 */
const updateUserStatus = asyncHandler(async (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return next(new AppError('Invalid user identifier.', 400));
  }
  if (String(req.user._id) === String(req.params.id)) {
    return next(new AppError('Administrators cannot change their own active status.', 403));
  }

  const { isActive } = req.body;
  if (typeof isActive !== 'boolean') {
    return next(new AppError('Please provide isActive boolean status.', 400));
  }

  const user = await User.findByIdAndUpdate(
    req.params.id,
    { isActive },
    { new: true }
  );

  if (!user) {
    return next(new AppError('User not found.', 404));
  }

  await logAuditAction({
    req,
    action: 'USER_UPDATE',
    entityType: 'User',
    entityId: user._id,
    details: { updatedStatus: user.isActive },
  });

  sendSuccess(res, 200, `User account ${user.isActive ? 'activated' : 'deactivated'} successfully.`, {
    user,
  });
});

/**
 * @desc    Assign an existing user to an existing active operator (Admin only)
 * @route   PATCH /api/users/:id/operator
 * @access  Private (Admin)
 */
const assignOperator = asyncHandler(async (req, res, next) => {
  if (req.user?.role !== 'admin') {
    return next(new AppError('Only administrators can assign operator access.', 403));
  }

  const userId = req.params.id;
  const { operatorId } = req.body || {};
  if (!mongoose.isValidObjectId(userId) || !mongoose.isValidObjectId(operatorId)) {
    return next(new AppError('Please provide valid user and operator IDs.', 400));
  }

  if (String(req.user._id) === String(userId)) {
    return next(new AppError('Administrators cannot assign operator access to themselves.', 403));
  }

  const [targetUser, operator] = await Promise.all([
    User.findById(userId),
    Operator.findOne({ _id: operatorId, isActive: true }),
  ]);

  if (!targetUser) {
    return next(new AppError('User not found.', 404));
  }
  if (targetUser.role === 'admin') {
    return next(new AppError('An administrator cannot be reassigned as an operator.', 400));
  }
  if (!operator) {
    return next(new AppError('Active operator not found.', 404));
  }

  // Update role and company link together on the same user document.
  const updatedUser = await User.findOneAndUpdate(
    { _id: targetUser._id },
    { $set: { role: 'operator', operatorId: operator._id } },
    { new: true, runValidators: true }
  ).select('-passwordResetToken -passwordResetExpires');

  if (!updatedUser) {
    return next(new AppError('User could not be updated.', 409));
  }

  await logAuditAction({
    req,
    action: 'USER_UPDATE',
    entityType: 'User',
    entityId: updatedUser._id,
    details: { role: 'operator', operatorId: String(operator._id) },
  });

  const userData = updatedUser.toObject ? updatedUser.toObject() : { ...updatedUser };
  delete userData.password;
  delete userData.passwordResetToken;
  delete userData.passwordResetExpires;

  sendSuccess(res, 200, 'Operator access assigned successfully.', { user: userData });
});

module.exports = {
  getProfile,
  updateProfile,
  getAllUsers,
  getUserById,
  updateUserStatus,
  assignOperator,
};
