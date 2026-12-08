const { AppError } = require('../utils/helpers');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const DEFAULT_CLIENT_URL = 'http://localhost:5173';

const parseOrigin = (value) => {
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    const origin = new URL(value).origin;
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
};

const requestOriginGuard = (req, res, next) => {
  if (SAFE_METHODS.has(req.method)) return next();

  const hasBearerToken = /^Bearer\s+\S+$/i.test(req.headers?.authorization || '');
  if (hasBearerToken) return next();

  const expectedOrigin = parseOrigin(process.env.CLIENT_URL || DEFAULT_CLIENT_URL);
  const originHeader = req.get?.('origin') || req.headers?.origin;
  const refererHeader = req.get?.('referer') || req.headers?.referer;
  const requestOrigin = originHeader
    ? parseOrigin(originHeader)
    : parseOrigin(refererHeader);
  const hasOriginMetadata = Boolean(originHeader || refererHeader);

  if (!hasOriginMetadata) {
    if (req.cookies?.jwt) {
      return next(new AppError('Request origin could not be verified.', 403));
    }
    return next();
  }

  if (!expectedOrigin || !requestOrigin || requestOrigin !== expectedOrigin) {
    return next(new AppError('Request origin is not allowed.', 403));
  }

  return next();
};

module.exports = requestOriginGuard;
