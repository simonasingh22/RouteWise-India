const crypto = require('crypto');
const Payment = require('./Payment.model');
const { AppError, asyncHandler, sendSuccess } = require('../../utils/helpers');
const { logAuditAction } = require('../../middleware/audit');
const Booking = require('../bookings/Booking.model');
const {
  getActiveOperatorCompanyId,
  assertOperatorOwnsBooking,
} = require('../../utils/operatorAuthorization');

const isSimulationAllowed = (env = process.env) =>
  env.NODE_ENV === 'development' || env.NODE_ENV === 'test';

const assertCanAccessPayment = async (user, payment, operatorCompanyId) => {
  if (!user?._id) {
    throw new AppError('You are not logged in. Please log in to get access.', 401);
  }
  if (!payment) {
    throw new AppError('Payment record not found.', 404);
  }
  if (user.role === 'admin') return;
  if (user.role === 'operator') {
    const operatorId = operatorCompanyId || await getActiveOperatorCompanyId(user);
    const booking = payment.bookingId
      ? await Booking.findById(payment.bookingId._id || payment.bookingId)
      : null;
    return assertOperatorOwnsBooking(operatorId, booking);
  }
  if (String(payment.userId?._id || payment.userId) !== String(user._id)) {
    throw new AppError('Payment record not found.', 404);
  }
};

const isValidRazorpaySignature = (orderId, paymentId, signature, secret) => {
  if (!orderId || !paymentId || !signature || !secret || secret === 'placeholder_secret') return false;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  if (expected.length !== signature.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
};

const toAmountInPaise = (amount) => {
  const amountInRupees = Number(amount);
  if (!Number.isFinite(amountInRupees) || amountInRupees <= 0) return null;
  const amountInPaise = Math.round(amountInRupees * 100);
  return Number.isSafeInteger(amountInPaise) && amountInPaise > 0 ? amountInPaise : null;
};

const getRazorpayCredentials = () => {
  const keyId = process.env.RAZORPAY_KEY_ID || '';
  const keySecret = process.env.RAZORPAY_KEY_SECRET || '';
  if (!keyId.startsWith('rzp_test_') || keyId === 'rzp_test_placeholder' || !keySecret) return null;
  return { keyId, keySecret };
};

const makeOrderReceipt = (userId, idempotencyKey) => {
  const digest = crypto.createHash('sha256').update(`${userId}:${idempotencyKey}`).digest('hex').slice(0, 32);
  return `bb_${digest}`;
};

const getOrderResult = (payment, amountInPaise, keyId) => ({
  orderId: payment.razorpayOrderId,
  amount: amountInPaise,
  currency: payment.currency,
  keyId: keyId || null,
  receipt: payment.receipt,
  paymentId: payment._id,
  gateway: payment.gateway,
});

const sendCapturedPayment = (res, payment) => sendSuccess(res, 200, 'Payment verified and captured successfully.', {
  verified: true,
  paymentId: payment.razorpayPaymentId,
  orderId: payment.razorpayOrderId,
  status: 'captured',
});

const fetchRazorpayPayment = async (paymentId, credentials) => {
  let response;
  try {
    response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${credentials.keyId}:${credentials.keySecret}`).toString('base64')}`,
      },
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new AppError('Unable to confirm payment status with Razorpay. Please retry verification.', 502);
  }

  if (!response.ok) {
    throw new AppError('Unable to confirm payment status with Razorpay. Please retry verification.', 502);
  }

  try {
    return await response.json();
  } catch {
    throw new AppError('Razorpay returned an invalid payment status response.', 502);
  }
};

/**
 * @desc    Expose non-secret payment gateway capabilities for checkout UI
 * @route   GET /api/payments/config
 * @access  Private
 */
const getPaymentConfig = asyncHandler(async (req, res) => {
  const credentials = getRazorpayCredentials();
  sendSuccess(res, 200, 'Payment capabilities retrieved.', {
    razorpayEnabled: Boolean(credentials),
    simulationEnabled: isSimulationAllowed(),
  });
});

/**
 * @desc    Create Razorpay Order (Test Mode)
 * @route   POST /api/payments/create-order
 * @access  Private
 */
const createOrder = asyncHandler(async (req, res, next) => {
  const {
    amount,
    currency = 'INR',
    bookingId,
    idempotencyKey: suppliedIdempotencyKey,
    gateway: requestedGateway,
  } = req.body;

  if (typeof currency !== 'string' || currency.toUpperCase() !== 'INR') {
    return next(new AppError('Only INR payments are supported.', 400));
  }
  const normalizedCurrency = 'INR';
  if (requestedGateway !== undefined && !['razorpay', 'test_simulation'].includes(requestedGateway)) {
    return next(new AppError('Payment gateway must be razorpay or test_simulation.', 400));
  }
  if (
    suppliedIdempotencyKey !== undefined &&
    (typeof suppliedIdempotencyKey !== 'string' || !suppliedIdempotencyKey.trim() || suppliedIdempotencyKey.length > 128)
  ) {
    return next(new AppError('Idempotency key must be a non-empty string of at most 128 characters.', 400));
  }

  const credentials = getRazorpayCredentials();
  const gateway = requestedGateway || (credentials ? 'razorpay' : 'test_simulation');
  if (gateway === 'razorpay' && !credentials) {
    return next(new AppError('Razorpay test credentials are not configured.', 503));
  }
  if (gateway === 'test_simulation' && !isSimulationAllowed()) {
    return next(new AppError('Payment simulation is disabled in production.', 403));
  }

  let linkedBooking = null;
  let authoritativeAmount = amount;
  if (bookingId) {
    linkedBooking = await Booking.findById(bookingId);
    if (!linkedBooking || String(linkedBooking.userId) !== String(req.user._id)) {
      return next(new AppError('Booking not found.', 404));
    }
    if (linkedBooking.bookingStatus !== 'pending') {
      return next(new AppError('Payment amount does not match the pending booking.', 400));
    }
    if (linkedBooking.lockExpiresAt && new Date(linkedBooking.lockExpiresAt) <= new Date()) {
      return next(new AppError('Seat reservation expired. Please select your seats again.', 409));
    }
    if (amount !== undefined && Number(linkedBooking.totalAmount) !== Number(amount)) {
      return next(new AppError('Payment amount does not match the pending booking.', 400));
    }
    authoritativeAmount = linkedBooking.totalAmount;
  }

  const amountInPaise = toAmountInPaise(authoritativeAmount);
  if (!amountInPaise) {
    return next(new AppError('Please provide a valid payment amount.', 400));
  }

  const idempotencyKey = suppliedIdempotencyKey?.trim() || crypto.randomUUID();
  const orderReceipt = makeOrderReceipt(req.user._id, idempotencyKey);
  let existingPayment = await Payment.findOne({ userId: req.user._id, idempotencyKey });
  if (existingPayment) {
    if (
      Number(existingPayment.amount) !== amountInPaise / 100 ||
      existingPayment.currency !== normalizedCurrency ||
      existingPayment.gateway !== gateway ||
      (bookingId && existingPayment.bookingId && String(existingPayment.bookingId) !== String(bookingId))
    ) {
      return next(new AppError('This idempotency key was already used for a different payment request.', 409));
    }
    if (existingPayment.orderCreationStatus === 'ready' && existingPayment.razorpayOrderId) {
      if (linkedBooking && !linkedBooking.paymentId) {
        linkedBooking.paymentId = existingPayment._id;
        await linkedBooking.save();
      }
      return sendSuccess(res, 200, 'Existing payment order returned (idempotent).', {
        ...getOrderResult(existingPayment, amountInPaise, gateway === 'razorpay' ? credentials.keyId : null),
      });
    }
    if (existingPayment.orderCreationStatus === 'failed') {
      return next(new AppError('Payment order creation failed. Start a new payment attempt.', 409));
    }
    return next(new AppError('Payment order creation is still being processed. Retry with the same request shortly.', 409));
  }

  const localOrderId = gateway === 'test_simulation' ? `order_sim_${crypto.randomUUID()}` : undefined;
  let paymentDoc;
  try {
    paymentDoc = await Payment.create({
      ...(bookingId ? { bookingId } : {}),
      userId: req.user._id,
      amount: amountInPaise / 100,
      currency: normalizedCurrency,
      gateway,
      idempotencyKey,
      receipt: orderReceipt,
      orderCreationStatus: gateway === 'test_simulation' ? 'ready' : 'creating',
      ...(localOrderId ? { razorpayOrderId: localOrderId } : {}),
      status: 'created',
    });
  } catch (error) {
    if (error.code === 11000) {
      existingPayment = await Payment.findOne({ userId: req.user._id, idempotencyKey });
      if (existingPayment?.orderCreationStatus === 'ready' && existingPayment.razorpayOrderId) {
        return sendSuccess(res, 200, 'Existing payment order returned (idempotent).', {
          ...getOrderResult(existingPayment, amountInPaise, gateway === 'razorpay' ? credentials.keyId : null),
        });
      }
      return next(new AppError('Payment order creation is already in progress for this request.', 409));
    }
    throw error;
  }

  if (gateway === 'razorpay') {
    let response;
    try {
      const basicAuth = Buffer.from(`${credentials.keyId}:${credentials.keySecret}`).toString('base64');
      response = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Basic ${basicAuth}`,
        },
        body: JSON.stringify({
          amount: amountInPaise,
          currency: normalizedCurrency,
          receipt: orderReceipt,
        }),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      paymentDoc.orderCreationStatus = 'failed';
      paymentDoc.status = 'failed';
      paymentDoc.failureReason = 'Razorpay order creation failed.';
      await paymentDoc.save();
      return next(new AppError('Razorpay order creation failed.', 502));
    }

    if (!response.ok) {
      paymentDoc.orderCreationStatus = 'failed';
      paymentDoc.status = 'failed';
      paymentDoc.failureReason = 'Razorpay order creation failed.';
      await paymentDoc.save();
      return next(new AppError('Razorpay order creation failed.', 502));
    }

    let data;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (
      !data?.id ||
      Number(data.amount) !== amountInPaise ||
      data.currency !== normalizedCurrency ||
      (data.receipt && data.receipt !== orderReceipt)
    ) {
      paymentDoc.orderCreationStatus = 'failed';
      paymentDoc.status = 'failed';
      paymentDoc.failureReason = 'Razorpay returned an invalid order response.';
      await paymentDoc.save();
      return next(new AppError('Razorpay returned an invalid order response.', 502));
    }

    paymentDoc.razorpayOrderId = data.id;
    paymentDoc.orderCreationStatus = 'ready';
    try {
      await paymentDoc.save();
    } catch {
      return next(new AppError('Razorpay created the order, but it could not be recorded. Retry with the same request key.', 503));
    }
  }

  if (linkedBooking && !linkedBooking.paymentId) {
    linkedBooking.paymentId = paymentDoc._id;
    await linkedBooking.save();
  }

  await logAuditAction({
    req,
    action: 'PAYMENT_INITIATED',
    entityType: 'Payment',
    entityId: paymentDoc.razorpayOrderId,
    details: { amount: amountInPaise / 100, currency: normalizedCurrency, orderId: paymentDoc.razorpayOrderId, bookingId },
  });

  sendSuccess(res, 201, 'Payment order created successfully.', {
    ...getOrderResult(paymentDoc, amountInPaise, gateway === 'razorpay' ? credentials.keyId : null),
  });
});

/**
 * @desc    Verify Razorpay payment signature and capture payment
 * @route   POST /api/payments/verify
 * @access  Private
 */
const verifyPayment = asyncHandler(async (req, res, next) => {
  const {
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
    bookingId,
    isSimulation = false,
  } = req.body;

  if (!razorpayOrderId || !razorpayPaymentId) {
    return next(new AppError('Please provide razorpayOrderId and razorpayPaymentId.', 400));
  }
  if (typeof isSimulation !== 'boolean') {
    return next(new AppError('isSimulation must be a boolean.', 400));
  }

  // Bind verification to the authenticated user's order before signature or
  // simulation handling. The client flag alone never establishes simulation.
  const payment = await Payment.findOne({ razorpayOrderId, userId: req.user._id });
  if (!payment) {
    return next(new AppError('Payment order was not found for this account.', 404));
  }
  if (payment.orderCreationStatus !== 'ready') {
    return next(new AppError('Payment order is not ready for verification.', 409));
  }

  if (req.user.role === 'operator') {
    if (!payment.bookingId) {
      return next(new AppError('Payment order was not found for this account.', 404));
    }
    const operatorLinkedBooking = await Booking.findById(payment.bookingId);
    try {
      await assertOperatorOwnsBooking(req.operatorCompanyId, operatorLinkedBooking);
    } catch {
      return next(new AppError('Payment order was not found for this account.', 404));
    }
  }

  if (bookingId) {
    const requestedBooking = await Booking.findById(bookingId).select('userId tripId busId operatorId');
    if (
      !requestedBooking ||
      (req.user.role === 'operator'
        ? String(payment.bookingId) !== String(bookingId)
        : String(requestedBooking.userId) !== String(req.user._id)) ||
      (payment.bookingId && String(payment.bookingId) !== String(bookingId))
    ) {
      return next(new AppError('Payment order was not found for this account.', 404));
    }
    if (req.user.role === 'operator') {
      try {
        await assertOperatorOwnsBooking(req.operatorCompanyId, requestedBooking);
      } catch {
        return next(new AppError('Payment order was not found for this account.', 404));
      }
    }
  }

  if (payment.bookingId && req.user.role !== 'operator') {
    const linkedBooking = await Booking.findById(payment.bookingId).select('userId');
    if (!linkedBooking || String(linkedBooking.userId) !== String(req.user._id)) {
      return next(new AppError('Payment order was not found for this account.', 404));
    }
  }

  if (payment.status === 'captured') {
    if (payment.razorpayPaymentId !== razorpayPaymentId) {
      return next(new AppError('This order is already captured by a different payment.', 409));
    }
    if (payment.gateway === 'razorpay' && payment.razorpaySignature !== razorpaySignature) {
      return next(new AppError('Payment signature verification failed.', 400));
    }
    if (payment.gateway === 'test_simulation' && isSimulation !== true) {
      return next(new AppError('Payment signature verification failed.', 400));
    }
    return sendCapturedPayment(res, payment);
  }

  const isSimulationPayment = payment.gateway === 'test_simulation';
  if (isSimulationPayment && process.env.NODE_ENV === 'production') {
    return next(new AppError('Payment simulation is disabled in production.', 403));
  }
  const credentials = isSimulationPayment ? null : getRazorpayCredentials();
  if (!isSimulationPayment && !credentials) {
    return next(new AppError('Razorpay test credentials are not configured.', 503));
  }
  const isValid = isSimulationPayment
    ? isSimulation === true
    : isSimulation === false && isValidRazorpaySignature(
      payment.razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
      credentials.keySecret
    );

  if (!isValid) {
    await logAuditAction({
      req,
      action: 'PAYMENT_FAILED',
      entityType: 'Payment',
      entityId: razorpayOrderId,
      details: { reason: 'Invalid signature', razorpayPaymentId },
    });
    return next(new AppError('Payment signature verification failed.', 400));
  }

  // 2. Update Payment Document. Repeated verification returns the same payment.
  if (payment.status === 'refunded') {
    return next(new AppError('This payment has already been refunded.', 409));
  }

  if (!isSimulationPayment) {
    let gatewayPayment;
    try {
      gatewayPayment = await fetchRazorpayPayment(razorpayPaymentId, credentials);
    } catch (error) {
      return next(error);
    }

    if (
      gatewayPayment?.id !== razorpayPaymentId ||
      gatewayPayment?.order_id !== payment.razorpayOrderId ||
      Number(gatewayPayment?.amount) !== toAmountInPaise(payment.amount) ||
      gatewayPayment?.currency !== payment.currency
    ) {
      return next(new AppError('Razorpay payment does not match this order.', 409));
    }

    if (!['captured', 'authorized', 'failed'].includes(gatewayPayment.status)) {
      return next(new AppError('Razorpay has not confirmed a completed payment.', 409));
    }

    if (gatewayPayment.status !== 'captured') {
      try {
        const updatedPayment = await Payment.findOneAndUpdate(
          {
            _id: payment._id,
            userId: req.user._id,
            gateway: 'razorpay',
            status: { $in: ['created', 'authorized', 'failed'] },
          },
          {
            $set: {
              status: gatewayPayment.status,
              razorpayPaymentId,
              razorpaySignature,
            },
          },
          { new: true, runValidators: true }
        );
        if (!updatedPayment) {
          const latestPayment = await Payment.findById(payment._id);
          if (latestPayment?.status === 'captured' && latestPayment.razorpayPaymentId === razorpayPaymentId) {
            return sendCapturedPayment(res, latestPayment);
          }
          return next(new AppError('Payment state changed while verification was in progress. Retry verification.', 409));
        }
      } catch (error) {
        if (error.code === 11000) {
          return next(new AppError('This Razorpay payment is already linked to another payment record.', 409));
        }
        throw error;
      }
      if (gatewayPayment.status === 'failed') {
        return next(new AppError('Razorpay reports that this payment failed. Retry with a new payment attempt.', 402));
      }
      return next(new AppError('Razorpay authorized the payment but has not captured it yet.', 409));
    }
  } else if (payment.status === 'captured') {
    return next(new AppError('This order is already captured.', 409));
  }

  let capturedPayment;
  try {
    capturedPayment = await Payment.findOneAndUpdate(
      {
        _id: payment._id,
        userId: req.user._id,
        gateway: payment.gateway,
        status: { $in: ['created', 'authorized', 'failed'] },
      },
      {
        $set: {
          status: 'captured',
          razorpayPaymentId,
          razorpaySignature: isSimulationPayment ? null : razorpaySignature,
        },
      },
      { new: true, runValidators: true }
    );
  } catch (error) {
    if (error.code === 11000) {
      return next(new AppError('This payment is already linked to another payment record.', 409));
    }
    throw error;
  }

  if (!capturedPayment) {
    const latestPayment = await Payment.findById(payment._id);
    if (latestPayment?.status === 'captured' && latestPayment.razorpayPaymentId === razorpayPaymentId) {
      return sendCapturedPayment(res, latestPayment);
    }
    return next(new AppError('Payment state changed while verification was in progress. Retry verification.', 409));
  }

  await logAuditAction({
    req,
    action: 'PAYMENT_SUCCESS',
    entityType: 'Payment',
    entityId: razorpayPaymentId,
    details: { orderId: razorpayOrderId, bookingId },
  });

  sendCapturedPayment(res, capturedPayment);
});

/**
 * @desc    Get payment receipt and audit details
 * @route   GET /api/payments/:id
 * @access  Private
 */
const getPaymentById = asyncHandler(async (req, res, next) => {
  const payment = await Payment.findById(req.params.id)
    .populate('bookingId', 'pnr totalAmount userId')
    .populate('userId', 'name email');

  if (!payment) {
    return next(new AppError('Payment record not found.', 404));
  }

  try {
    await assertCanAccessPayment(req.user, payment, req.operatorCompanyId);
  } catch (error) {
    return next(error);
  }

  if (req.user.role === 'customer') {
    const paymentRecord = payment.toObject ? payment.toObject() : payment;
    const booking = paymentRecord.bookingId;
    if (booking) {
      const linkedBooking = await Booking.findById(booking._id || booking).select('userId');
      if (!linkedBooking || String(linkedBooking.userId) !== String(req.user._id)) {
        return next(new AppError('Payment record not found.', 404));
      }
    }
    sendSuccess(res, 200, 'Payment details retrieved.', {
      payment: {
        _id: paymentRecord._id,
        bookingId: booking && typeof booking === 'object'
          ? { _id: booking._id, pnr: booking.pnr, totalAmount: booking.totalAmount }
          : booking,
        amount: paymentRecord.amount,
        currency: paymentRecord.currency,
        status: paymentRecord.status,
        refund: paymentRecord.refund,
        createdAt: paymentRecord.createdAt,
        updatedAt: paymentRecord.updatedAt,
      },
    });
    return;
  }

  const paymentRecord = payment.toObject ? payment.toObject() : payment;
  const populatedBooking = paymentRecord.bookingId;
  const populatedUser = paymentRecord.userId;
  sendSuccess(res, 200, 'Payment details retrieved.', {
    payment: {
      _id: paymentRecord._id,
      bookingId: populatedBooking && typeof populatedBooking === 'object'
        ? { _id: populatedBooking._id, pnr: populatedBooking.pnr, totalAmount: populatedBooking.totalAmount }
        : populatedBooking,
      userId: populatedUser && typeof populatedUser === 'object'
        ? { _id: populatedUser._id, name: populatedUser.name, email: populatedUser.email }
        : populatedUser,
      amount: paymentRecord.amount,
      currency: paymentRecord.currency,
      gateway: paymentRecord.gateway,
      razorpayOrderId: paymentRecord.razorpayOrderId,
      razorpayPaymentId: paymentRecord.razorpayPaymentId,
      status: paymentRecord.status,
      refund: paymentRecord.refund,
      createdAt: paymentRecord.createdAt,
      updatedAt: paymentRecord.updatedAt,
    },
  });
});

module.exports = {
  getPaymentConfig,
  createOrder,
  verifyPayment,
  getPaymentById,
  isValidRazorpaySignature,
  assertCanAccessPayment,
};
