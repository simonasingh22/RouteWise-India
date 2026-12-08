const rateLimit = require('express-rate-limit');

const createSensitiveLimiter = (max, message) => rateLimit({
  windowMs: 15 * 60 * 1000,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message },
});

module.exports = {
  createSensitiveLimiter,
  paymentLimiter: createSensitiveLimiter(80, 'Too many payment requests. Please try again later.'),
  cancellationReadLimiter: createSensitiveLimiter(100, 'Too many cancellation requests. Please try again later.'),
  cancellationWriteLimiter: createSensitiveLimiter(20, 'Too many cancellation attempts. Please try again later.'),
  seatMutationLimiter: createSensitiveLimiter(100, 'Too many seat changes. Please try again later.'),
  foodOrderLimiter: createSensitiveLimiter(30, 'Too many food order attempts. Please try again later.'),
  passwordResetLimiter: createSensitiveLimiter(10, 'Too many password reset attempts. Please try again later.'),
};
