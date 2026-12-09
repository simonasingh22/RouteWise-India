/**
 * RouteWise India – Express Server
 * ALGIONS AI LABS PRIVATE LIMITED
 */

require('dotenv').config();
const { getJwtSecret } = require('./config/auth');
getJwtSecret();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const swaggerUi = require('swagger-ui-express');
const mongoose = require('mongoose');
const { getDatabaseReadiness } = require('./utils/readiness');

const connectDB = require('./config/db');
const swaggerSpec = require('./config/swagger');
const errorHandler = require('./middleware/errorHandler');
const requestOriginGuard = require('./middleware/requestOriginGuard');

// ─── Route modules (stubs – fully implemented in later phases) ───
const authRoutes = require('./modules/auth/auth.routes');
const userRoutes = require('./modules/users/users.routes');
const operatorRoutes = require('./modules/operators/operators.routes');
const busRoutes = require('./modules/buses/buses.routes');
const routeRoutes = require('./modules/routes/routes.routes');
const tripRoutes = require('./modules/trips/trips.routes');
const seatRoutes = require('./modules/seats/seats.routes');
const bookingRoutes = require('./modules/bookings/bookings.routes');
const paymentRoutes = require('./modules/payments/payments.routes');
const cancellationRoutes = require('./modules/cancellations/cancellations.routes');
const reportRoutes = require('./modules/reports/reports.routes');
const auditLogRoutes = require('./modules/auditLogs/auditLogs.routes');
const foodRoutes = require('./modules/food/food.routes');

const app = express();

if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// ─── Security & Utility Middleware ───────────────────────────────
const apiHelmet = helmet();
const swaggerHelmet = helmet({ contentSecurityPolicy: false });
app.use((req, res, next) => {
  const isSwaggerRequest = req.path === '/api/docs' || req.path.startsWith('/api/docs/');
  return (isSwaggerRequest ? swaggerHelmet : apiHelmet)(req, res, next);
});

app.use(
  cors({
    origin: process.env.CLIENT_URL || 'http://localhost:5173',
    credentials: true, // Allow cookies
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

app.use(cookieParser());
app.use(requestOriginGuard);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));

// ─── HTTP Request Logger (dev only) ──────────────────────────────
if (process.env.NODE_ENV === 'development') {
  // Deliberately omit the URL because reset tokens and other identifiers may
  // be present in paths or query strings.
  app.use(morgan(':method :status :res[content-length] - :response-time ms'));
}

// ─── Global Rate Limiter ─────────────────────────────────────────
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 500,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests. Please try again later.' },
});
app.use('/api', globalLimiter);

// ─── Stricter Rate Limiter for Auth routes ────────────────────────
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: { success: false, message: 'Too many login attempts. Please try again in 15 minutes.' },
});

// ─── Swagger API Documentation ────────────────────────────────────
app.use(
  '/api/docs',
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, {
    customCss: '.swagger-ui .topbar { display: none }',
    customSiteTitle: 'RouteWise India API Docs',
  })
);

// ─── Health Check ────────────────────────────────────────────────
/**
 * @swagger
 * /health:
 *   get:
 *     summary: Server health check
 *     tags: [System]
 *     security: []
 *     responses:
 *       200:
 *         description: Server is running
 */
app.get('/api/health', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'RouteWise India API is running',
    environment: process.env.NODE_ENV,
    timestamp: new Date().toISOString(),
    version: '1.0.0',
  });
});

/**
 * @swagger
 * /ready:
 *   get:
 *     summary: Database readiness check for deployment probes
 *     tags: [System]
 *     security: []
 *     responses:
 *       200:
 *         description: API and MongoDB are ready
 *       503:
 *         description: MongoDB is not connected
 */
app.get('/api/ready', (req, res) => {
  const readiness = getDatabaseReadiness(mongoose.connection.readyState);
  res.status(readiness.statusCode).json({ ...readiness.body, timestamp: new Date().toISOString() });
});

// ─── API Routes ──────────────────────────────────────────────────
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/operators', operatorRoutes);
app.use('/api/buses', busRoutes);
app.use('/api/routes', routeRoutes);
app.use('/api/trips', tripRoutes);
app.use('/api/seats', seatRoutes);
app.use('/api/bookings', bookingRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/cancellations', cancellationRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/audit-logs', auditLogRoutes);
app.use('/api/food', foodRoutes);

// ─── 404 Handler ─────────────────────────────────────────────────
app.all('{*path}', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'Route not found.',
  });
});

// ─── Global Error Handler ────────────────────────────────────────
app.use(errorHandler);

// ─── Start Server ────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;
const startServer = async () => {
  await connectDB();
  const server = app.listen(PORT, () => {
    console.log(`\n🚌 RouteWise India server running in ${process.env.NODE_ENV} mode on port ${PORT}`);
    console.log(`📚 API Docs: http://localhost:${PORT}/api/docs`);
    console.log(`💚 Health:   http://localhost:${PORT}/api/health\n`);
  });

  return server;
};

if (require.main === module) {
  startServer()
    .then((server) => {
      process.on('unhandledRejection', (err) => {
        console.error(`❌ Unhandled Rejection (${err?.name || 'Error'}).`);
        server.close(() => process.exit(1));
      });
    })
    .catch((error) => {
      console.error(`❌ Server startup failed (${error?.name || 'Error'}).`);
      process.exitCode = 1;
    });
}

module.exports = app;
module.exports.startServer = startServer;
