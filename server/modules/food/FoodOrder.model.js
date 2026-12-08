const crypto = require('crypto');
const mongoose = require('mongoose');

const FOOD_ORDER_STATUSES = [
  'pending',
  'accepted',
  'preparing',
  'ready_for_pickup',
  'picked_up',
  'cancelled',
  'rejected',
];

/**
 * Embedded FoodOrderItem Snapshot Schema
 * Captures menu item name and price at order creation so later menu updates never alter past orders.
 */
const foodOrderItemSchema = new mongoose.Schema(
  {
    menuItemId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FoodMenuItem',
      required: true,
    },
    itemName: {
      type: String,
      required: true,
      trim: true,
    },
    unitPrice: {
      type: Number,
      required: true,
      min: [0, 'Unit price cannot be negative'],
    },
    quantity: {
      type: Number,
      required: true,
      min: [1, 'Quantity must be at least 1'],
      max: [20, 'Quantity cannot exceed 20'],
    },
    lineTotal: {
      type: Number,
      required: true,
      min: [0, 'Line total cannot be negative'],
    },
  },
  { _id: false }
);

const statusHistorySchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: FOOD_ORDER_STATUSES,
      required: true,
    },
    changedAt: {
      type: Date,
      default: Date.now,
    },
    changedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    changedByRole: {
      type: String,
      default: 'system',
    },
    reason: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { _id: false }
);

const generateFoodOrderCode = () => {
  const now = new Date();
  const datePart =
    now.getUTCFullYear().toString() +
    String(now.getUTCMonth() + 1).padStart(2, '0') +
    String(now.getUTCDate()).padStart(2, '0');
  const randomSuffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `FOOD-${datePart}-${randomSuffix}`;
};

/**
 * FoodOrder Model (Schema foundation for Phase 2B.3 lifecycle)
 * Strictly restricted to pay_at_pickup for this MVP (no Razorpay coupling).
 */
const foodOrderSchema = new mongoose.Schema(
  {
    orderCode: {
      type: String,
      unique: true,
      trim: true,
      uppercase: true,
    },
    bookingId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Booking',
      required: [true, 'Booking reference is required'],
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true,
    },
    tripId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Trip',
      required: [true, 'Trip reference is required'],
      index: true,
    },
    operatorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Operator',
      required: [true, 'Operator reference is required'],
      index: true,
    },
    foodStopId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FoodStop',
      required: [true, 'Food stop reference is required'],
    },
    partnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FoodPartner',
      required: [true, 'Food partner reference is required'],
      index: true,
    },
    pickupStopSnapshot: {
      stopName: { type: String, required: true, trim: true },
      city: { type: String, required: true, trim: true },
      landmark: { type: String, trim: true, default: '' },
      pickupInstructions: { type: String, trim: true, default: '' },
    },
    items: {
      type: [foodOrderItemSchema],
      required: [true, 'At least one food item is required'],
      validate: [
        (arr) => Array.isArray(arr) && arr.length > 0 && arr.length <= 20,
        'Order must contain between 1 and 20 item lines',
      ],
    },
    totalAmount: {
      type: Number,
      required: [true, 'Total amount is required'],
      min: [0, 'Total amount cannot be negative'],
    },
    status: {
      type: String,
      enum: FOOD_ORDER_STATUSES,
      default: 'pending',
    },
    paymentMethod: {
      type: String,
      enum: ['pay_at_pickup'],
      default: 'pay_at_pickup',
    },
    paymentStatus: {
      type: String,
      enum: ['unpaid', 'paid_at_pickup', 'waived', 'not_applicable'],
      default: 'unpaid',
    },
    paidAt: {
      type: Date,
      default: null,
    },
    paidBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    waivedAt: {
      type: Date,
      default: null,
    },
    waivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    waivedReason: {
      type: String,
      trim: true,
      default: '',
      maxlength: [200, 'Payment waiver reason cannot exceed 200 characters'],
    },
    cancellationSource: {
      type: String,
      enum: ['passenger', 'partner', 'booking_cancelled', 'trip_cancelled'],
      default: null,
    },
    cancellationSourceRefId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    cancellationSync: {
      state: {
        type: String,
        enum: ['none', 'retry_pending', 'cancelled'],
        default: 'none',
      },
      scopeType: {
        type: String,
        enum: ['booking_cancelled', 'trip_cancelled', null],
        default: null,
      },
      sourceRefId: {
        type: mongoose.Schema.Types.ObjectId,
        default: null,
      },
      failedAttempts: {
        type: Number,
        default: 0,
        min: 0,
      },
      lastAttemptedAt: {
        type: Date,
        default: null,
      },
      lastError: {
        type: String,
        trim: true,
        default: '',
        maxlength: 280,
      },
    },
    specialInstructions: {
      type: String,
      trim: true,
      default: '',
      maxlength: [200, 'Special instructions cannot exceed 200 characters'],
    },
    cutoffAt: {
      type: Date,
      required: [true, 'Order cutoff timestamp is required'],
    },
    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: 128,
    },
    statusHistory: {
      type: [statusHistorySchema],
      default: [],
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

foodOrderSchema.index({ bookingId: 1, createdAt: -1 });
foodOrderSchema.index({ partnerId: 1, status: 1 });
foodOrderSchema.index({ tripId: 1, foodStopId: 1 });
foodOrderSchema.index({ status: 1, _id: 1 });
foodOrderSchema.index(
  { userId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  }
);

foodOrderSchema.pre('save', function () {
  if (!this.orderCode) {
    this.orderCode = generateFoodOrderCode();
  }
});

module.exports = mongoose.model('FoodOrder', foodOrderSchema);
module.exports.FOOD_ORDER_STATUSES = FOOD_ORDER_STATUSES;
