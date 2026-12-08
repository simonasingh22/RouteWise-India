const path = require('path');
const swaggerJsdoc = require('swagger-jsdoc');

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Bus Booking Management System API',
      version: '1.0.0',
      description: 'Complete REST API documentation for the Bus Booking Management System by ALGIONS AI LABS.',
      contact: {
        name: 'ALGIONS AI LABS',
        email: 'support@algions.com',
      },
    },
    servers: [
      {
        url: process.env.API_URL || `http://localhost:${process.env.PORT || 5000}/api`,
        description: process.env.API_URL ? 'Configured API server' : 'Development server',
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: 'jwt',
        },
      },
    },
    security: [{ bearerAuth: [] }, { cookieAuth: [] }],
  },
  apis: [
    path.join(__dirname, '../modules/**/*.js'),
    path.join(__dirname, '../server.js'),
  ],
};

const swaggerSpec = swaggerJsdoc(options);
module.exports = swaggerSpec;
