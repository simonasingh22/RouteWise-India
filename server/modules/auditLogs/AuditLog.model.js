const mongoose = require('mongoose');

/**
 * Audit Log Model
 * Comprehensive immutable audit trail for security and material business actions
 */
const auditLogSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    userName: {
      type: String,
      default: 'System',
    },
    userRole: {
      type: String,
      default: 'system',
    },
    action: {
      type: String,
      required: true,
      enum: [
        'USER_REGISTER',
        'USER_LOGIN',
        'USER_LOGOUT',
        'USER_UPDATE',
        'BUS_CREATE',
        'BUS_UPDATE',
        'BUS_DELETE',
        'ROUTE_CREATE',
        'ROUTE_UPDATE',
        'ROUTE_DELETE',
        'TRIP_CREATE',
        'TRIP_UPDATE',
        'TRIP_CANCEL',
        'SEAT_LOCK',
        'SEAT_RELEASE',
        'BOOKING_CREATE',
        'BOOKING_CONFIRM',
        'BOOKING_FAIL',
        'BOOKING_CANCEL',
        'PAYMENT_INITIATED',
        'PAYMENT_SUCCESS',
        'PAYMENT_FAILED',
        'PAYMENT_RECONCILE',
        'REFUND_PROCESSED',
        'FOOD_STOP_CREATE',
        'FOOD_STOP_UPDATE',
        'FOOD_STOP_DEACTIVATE',
        'FOOD_PARTNER_CREATE',
        'FOOD_PARTNER_UPDATE',
        'FOOD_PARTNER_DEACTIVATE',
        'FOOD_MENU_CREATE',
        'FOOD_MENU_UPDATE',
        'FOOD_MENU_DEACTIVATE',
        'FOOD_ORDER_CREATE',
        'FOOD_ORDER_STATUS_UPDATE',
        'FOOD_ORDER_CANCEL',
        'FOOD_ORDER_PAYMENT_RECORD',
        'FOOD_ORDER_PAYMENT_WAIVE',
        'FOOD_ORDER_SYNC_CANCEL',
        'FOOD_ORDER_PREP_DISRUPTION',
        'FOOD_ORDER_SYNC_FAILED',
        'TRIP_FOOD_CONFIG_UPDATE',
      ],
      index: true,
    },
    entityType: {
      type: String,
      required: true,
      enum: [
        'User',
        'Operator',
        'Bus',
        'Route',
        'Trip',
        'Seat',
        'Booking',
        'Payment',
        'Cancellation',
        'FoodStop',
        'FoodPartner',
        'FoodMenuItem',
        'FoodOrder',
        'System',
      ],
      index: true,
    },
    entityId: {
      type: String,
      default: null,
    },
    details: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    ipAddress: {
      type: String,
      default: null,
    },
    userAgent: {
      type: String,
      default: null,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: false,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// ─── Indexes ─────────────────────────────────────────────────────
auditLogSchema.index({ entityType: 1, entityId: 1 });
auditLogSchema.index({ userId: 1, timestamp: -1 });

module.exports = mongoose.model('AuditLog', auditLogSchema);
