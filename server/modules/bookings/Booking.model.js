const mongoose = require('mongoose');
const { generatePNR } = require('../../utils/pnrGenerator');

/**
 * Passenger Subschema
 */
const passengerSchema = new mongoose.Schema(
  {
    seatNumber: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    deck: {
      type: String,
      enum: ['lower', 'upper'],
      default: 'lower',
    },
    seatType: {
      type: String,
      enum: ['seater', 'sleeper'],
      default: 'seater',
    },
    name: {
      type: String,
      required: [true, 'Passenger name is required'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters'],
    },
    age: {
      type: Number,
      required: [true, 'Passenger age is required'],
      min: [1, 'Age must be at least 1'],
      max: [120, 'Age cannot exceed 120'],
    },
    gender: {
      type: String,
      required: [true, 'Passenger gender is required'],
      enum: ['male', 'female', 'other'],
    },
    fare: {
      type: Number,
      required: true,
      min: [0, 'Fare cannot be negative'],
    },
  },
  { _id: false }
);

/**
 * Booking Model
 * Master record of a confirmed or pending bus reservation
 */
const bookingSchema = new mongoose.Schema(
  {
    pnr: {
      type: String,
      unique: true,
      trim: true,
      uppercase: true,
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
    busId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Bus',
      required: [true, 'Bus reference is required'],
    },
    routeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Route',
      required: [true, 'Route reference is required'],
    },
    passengers: {
      type: [passengerSchema],
      required: [true, 'At least one passenger is required'],
      validate: [
        (arr) => arr.length > 0 && arr.length <= 6,
        'Booking must have between 1 and 6 passengers',
      ],
    },
    totalSeats: {
      type: Number,
      required: true,
      min: 1,
    },
    totalBaseFare: {
      type: Number,
      required: true,
      min: 0,
    },
    gstAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    discountAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    boardingPoint: {
      pointName: { type: String, required: true },
      landmark: { type: String, default: '' },
      time: { type: String, required: true },
    },
    droppingPoint: {
      pointName: { type: String, required: true },
      landmark: { type: String, default: '' },
      time: { type: String, required: true },
    },
    contactDetails: {
      email: {
        type: String,
        required: true,
        lowercase: true,
        trim: true,
        match: [/^\S+@\S+\.\S+$/, 'Invalid contact email'],
      },
      phone: {
        type: String,
        required: true,
        trim: true,
        match: [/^[6-9]\d{9}$/, 'Invalid 10-digit mobile number'],
      },
    },
    bookingStatus: {
      type: String,
      enum: ['pending', 'confirmed', 'cancelled', 'failed'],
      default: 'pending',
      index: true,
    },
    paymentStatus: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'refunded', 'partially_refunded'],
      default: 'pending',
      index: true,
    },
    paymentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Payment',
      default: null,
    },
    cancellation: {
      isCancelled: { type: Boolean, default: false },
      cancelledAt: { type: Date, default: null },
      cancellationReason: { type: String, default: '' },
      refundAmount: { type: Number, default: 0 },
      cancellationCharge: { type: Number, default: 0 },
      refundStatus: {
        type: String,
        enum: ['none', 'pending', 'processed', 'failed'],
        default: 'none',
      },
    },
    lockExpiresAt: {
      type: Date,
      default: null,
    },
    reconciliation: {
      status: {
        type: String,
        enum: ['none', 'refund_required', 'manual_refund_pending', 'simulated_refunded', 'resolved'],
        default: 'none',
      },
      reason: { type: String, default: '' },
      failedAt: { type: Date, default: null },
      resolvedAt: { type: Date, default: null },
    },
    foodOrderSync: {
      status: {
        type: String,
        enum: ['none', 'no_orders', 'completed', 'partial_failure', 'failed'],
        default: 'none',
      },
      source: {
        type: String,
        enum: ['booking_cancelled', 'trip_cancelled', null],
        default: null,
      },
      totalOrders: { type: Number, default: 0, min: 0 },
      cancelledCount: { type: Number, default: 0, min: 0 },
      alreadyTerminalCount: { type: Number, default: 0, min: 0 },
      failedCount: { type: Number, default: 0, min: 0 },
      failedOrderIds: {
        type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'FoodOrder' }],
        default: [],
        validate: [
          (arr) => !Array.isArray(arr) || arr.length <= 50,
          'failedOrderIds cannot store more than 50 entries',
        ],
      },
      disruptionsRecorded: { type: Number, default: 0, min: 0 },
      lastAttemptedAt: { type: Date, default: null },
      lastSucceededAt: { type: Date, default: null },
      recoveredAt: { type: Date, default: null },
      lastError: { type: String, trim: true, default: '', maxlength: 300 },
      durableTrackingSaved: { type: Boolean, default: false },
    },
    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: 128,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// ─── Indexes ─────────────────────────────────────────────────────
bookingSchema.index({ userId: 1, createdAt: -1 });
bookingSchema.index({ tripId: 1, bookingStatus: 1 });
bookingSchema.index({ operatorId: 1, createdAt: -1 });
bookingSchema.index(
  { userId: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  }
);

// ─── Auto-generate PNR ───────────────────────────────────────────
bookingSchema.pre('save', function () {
  if (!this.pnr) {
    this.pnr = generatePNR();
  }
});

module.exports = mongoose.model('Booking', bookingSchema);
