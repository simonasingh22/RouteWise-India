const mongoose = require('mongoose');

/**
 * FoodStop Model
 * Marks a validated route stop where approved food partners offer counter pickup.
 * Route.stops remains embedded/unmodified; FoodStop validates against route stops.
 */
const foodStopSchema = new mongoose.Schema(
  {
    routeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Route',
      required: [true, 'Route reference is required'],
      index: true,
    },
    stopName: {
      type: String,
      required: [true, 'Stop name is required'],
      trim: true,
      maxlength: [120, 'Stop name cannot exceed 120 characters'],
    },
    normalizedStopName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    stopOrder: {
      type: Number,
      required: [true, 'Stop order is required'],
      min: [1, 'Stop order must be at least 1'],
    },
    city: {
      type: String,
      required: [true, 'City is required'],
      trim: true,
      maxlength: [100, 'City cannot exceed 100 characters'],
    },
    landmark: {
      type: String,
      trim: true,
      default: '',
      maxlength: [200, 'Landmark cannot exceed 200 characters'],
    },
    pickupInstructions: {
      type: String,
      trim: true,
      default: '',
      maxlength: [300, 'Pickup instructions cannot exceed 300 characters'],
    },
    cutoffMinutesBeforeStop: {
      type: Number,
      default: 30,
      min: [5, 'Cutoff must be at least 5 minutes'],
      max: [360, 'Cutoff cannot exceed 360 minutes'],
    },
    estimatedDurationOffsetMinutes: {
      type: Number,
      default: 0,
      min: [0, 'Duration offset cannot be negative'],
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

foodStopSchema.index({ routeId: 1, normalizedStopName: 1 }, { unique: true });
foodStopSchema.index({ routeId: 1, isActive: 1 });

foodStopSchema.pre('validate', function () {
  if (typeof this.stopName === 'string') {
    this.normalizedStopName = this.stopName.trim().toLowerCase();
  }
});

module.exports = mongoose.model('FoodStop', foodStopSchema);
