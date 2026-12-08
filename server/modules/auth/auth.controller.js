const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../users/User.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const { getJwtSecret } = require('../../config/auth');

const cookieSecurityOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
});

/**
 * Sign JWT token for user
 */
const signToken = (id) => {
  return jwt.sign(
    { id },
    getJwtSecret(),
    {
      expiresIn: process.env.JWT_EXPIRES_IN || '7d',
    }
  );
};

/**
 * Set HTTP-only cookie and return token + sanitized user payload
 */
const createSendToken = (user, statusCode, req, res, message = 'Success') => {
  const token = signToken(user._id);

  const cookieOptions = {
    ...cookieSecurityOptions(),
    expires: new Date(
      Date.now() + (Number(process.env.JWT_COOKIE_EXPIRES_IN) || 7) * 24 * 60 * 60 * 1000
    ),
  };

  res.cookie('jwt', token, cookieOptions);

  // Remove password from output
  const userObj = user.toObject ? user.toObject() : { ...user };
  delete userObj.password;
  delete userObj.passwordResetToken;
  delete userObj.passwordResetExpires;

  res.status(statusCode).json({
    success: true,
    message,
    token,
    data: {
      user: userObj,
    },
  });
};

/**
 * @desc    Register a new user
 * @route   POST /api/auth/register
 * @access  Public
 */
const register = asyncHandler(async (req, res, next) => {
  const { name, email, password, phone } = req.body;

  if (!name || !email || !password) {
    return next(new AppError('Please provide name, email, and password.', 400));
  }

  const existingUser = await User.findOne({ email: email.toLowerCase() });
  if (existingUser) {
    return next(new AppError('An account with this email already exists.', 409));
  }

  // Public input is allowlisted; role and operator/company fields are never trusted.
  const newUser = await User.create({
    name,
    email,
    password,
    phone,
    role: 'customer',
  });

  await logAuditAction({
    req,
    action: 'USER_REGISTER',
    entityType: 'User',
    entityId: newUser._id,
    userId: newUser._id,
    userName: newUser.name,
    userRole: newUser.role,
    details: { email: newUser.email, role: newUser.role },
  });

  createSendToken(newUser, 201, req, res, 'Registration successful.');
});

/**
 * @desc    Log in user
 * @route   POST /api/auth/login
 * @access  Public
 */
const login = asyncHandler(async (req, res, next) => {
  const { email, password } = req.body;

  if (!email || !password) {
    return next(new AppError('Please provide both email and password.', 400));
  }

  // Find user and explicitly select password
  const user = await User.findOne({ email: email.toLowerCase() })
    .select('+password')
    .populate('operatorId', 'name contactEmail contactPhone logo rating totalRatings isActive cancellationPolicy');

  if (!user || !(await user.comparePassword(password))) {
    return next(new AppError('Invalid email or password.', 401));
  }

  if (!user.isActive) {
    return next(
      new AppError('Your account has been deactivated. Please contact support.', 403)
    );
  }

  user.lastLogin = new Date();
  await user.save({ validateBeforeSave: false });

  await logAuditAction({
    req,
    action: 'USER_LOGIN',
    entityType: 'User',
    entityId: user._id,
    userId: user._id,
    userName: user.name,
    userRole: user.role,
    details: { email: user.email, role: user.role },
  });

  createSendToken(user, 200, req, res, 'Login successful.');
});

/**
 * @desc    Get currently authenticated user
 * @route   GET /api/auth/me
 * @access  Private
 */
const getMe = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).populate(
    'operatorId',
    'name contactEmail contactPhone logo rating totalRatings isActive cancellationPolicy'
  );
  sendSuccess(res, 200, 'Current user retrieved.', { user });
});

/**
 * @desc    Log out user / clear cookie
 * @route   POST /api/auth/logout
 * @access  Private
 */
const logout = asyncHandler(async (req, res) => {
  res.cookie('jwt', 'loggedout', {
    ...cookieSecurityOptions(),
    expires: new Date(0),
  });

  if (req.user) {
    await logAuditAction({
      req,
      action: 'USER_LOGOUT',
      entityType: 'User',
      entityId: req.user._id,
      userId: req.user._id,
      userName: req.user.name,
      userRole: req.user.role,
    });
  }

  sendSuccess(res, 200, 'Logged out successfully.');
});

/**
 * @desc    Update password of currently logged-in user
 * @route   PATCH /api/auth/update-password
 * @access  Private
 */
const updatePassword = asyncHandler(async (req, res, next) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return next(new AppError('Please provide both current and new password.', 400));
  }

  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    return next(new AppError('New password must be at least 8 characters long.', 400));
  }

  const user = await User.findById(req.user._id).select('+password');
  if (!(await user.comparePassword(currentPassword))) {
    return next(new AppError('Your current password is incorrect.', 401));
  }

  user.password = newPassword;
  user.passwordChangedAt = new Date(Date.now() - 1000);
  await user.save();

  await logAuditAction({
    req,
    action: 'USER_UPDATE',
    entityType: 'User',
    entityId: user._id,
    details: { passwordUpdated: true },
  });

  createSendToken(user, 200, req, res, 'Password updated successfully.');
});

/**
 * @desc    Forgot password – generate reset token
 * @route   POST /api/auth/forgot-password
 * @access  Public
 */
const forgotPassword = asyncHandler(async (req, res, next) => {
  const { email } = req.body;
  if (!email || typeof email !== 'string') {
    return next(new AppError('Please provide an email address.', 400));
  }

  const user = await User.findOne({ email: email.toLowerCase() })
    .select('+passwordResetToken +passwordResetExpires');
  if (!user) {
    // Return standard message to prevent email enumeration
    return sendSuccess(res, 200, 'If that email is registered, a password reset link has been sent.');
  }

  // Generate random token
  const resetToken = crypto.randomBytes(32).toString('hex');
  user.passwordResetToken = crypto.createHash('sha256').update(resetToken).digest('hex');
  user.passwordResetExpires = Date.now() + 10 * 60 * 1000; // 10 minutes

  await user.save({ validateBeforeSave: false });

  // Never leak reset tokens in HTTP responses unless explicitly opted in during local development.
  const exposeDevToken =
    process.env.NODE_ENV === 'development' && process.env.ALLOW_DEV_RESET_TOKEN === 'true';

  sendSuccess(res, 200, 'If that email is registered, a password reset link has been sent.', {
    ...(exposeDevToken ? { resetToken } : {}),
  });
});

/**
 * @desc    Reset password using token
 * @route   PATCH /api/auth/reset-password/:token
 * @access  Public
 */
const resetPassword = asyncHandler(async (req, res, next) => {
  if (!req.params.token || typeof req.params.token !== 'string') {
    return next(new AppError('Token is invalid or has expired.', 400));
  }

  const hashedToken = crypto.createHash('sha256').update(req.params.token).digest('hex');

  const user = await User.findOne({
    passwordResetToken: hashedToken,
    passwordResetExpires: { $gt: Date.now() },
  }).select('+passwordResetToken +passwordResetExpires');

  if (!user) {
    return next(new AppError('Token is invalid or has expired.', 400));
  }

  if (!req.body.password || typeof req.body.password !== 'string' || req.body.password.length < 8) {
    return next(new AppError('Password must be at least 8 characters long.', 400));
  }

  user.password = req.body.password;
  user.passwordResetToken = undefined;
  user.passwordResetExpires = undefined;
  user.passwordChangedAt = new Date(Date.now() - 1000);
  await user.save();

  await logAuditAction({
    req,
    action: 'USER_UPDATE',
    entityType: 'User',
    entityId: user._id,
    userId: user._id,
    userName: user.name,
    userRole: user.role,
    details: { passwordReset: true },
  });

  createSendToken(user, 200, req, res, 'Password reset successfully.');
});

module.exports = {
  signToken,
  register,
  login,
  getMe,
  logout,
  updatePassword,
  forgotPassword,
  resetPassword,
};
