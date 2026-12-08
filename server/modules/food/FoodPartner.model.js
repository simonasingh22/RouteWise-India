const mongoose = require('mongoose');
const { isValidTimeString } = require('../../utils/dateTime');

/**
 * FoodPartner Model
 * Hybrid ownership:
 * - operatorId = null => Platform-wide admin-managed partner
 * - operatorId = ObjectId => Operator-owned partner restricted to that company
 */
const foodPartnerSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Partner name is required'],
      trim: true,
      minlength: [2, 'Partner name must be at least 2 characters'],
      maxlength: [120, 'Partner name cannot exceed 120 characters'],
    },
    foodStopId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FoodStop',
      required: [true, 'Food stop reference is required'],
      index: true,
    },
    operatorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Operator',
      default: null,
      index: true,
    },
    contactPhone: {
      type: String,
      trim: true,
      default: null,
      validate: {
        validator: (val) => val === null || val === undefined || val === '' || /^[6-9]\d{9}$/.test(val),
        message: 'Invalid 10-digit Indian mobile number',
      },
    },
    operatingHours: {
      openTime: {
        type: String,
        default: '06:00',
        trim: true,
        validate: {
          validator: isValidTimeString,
          message: 'openTime must use 24-hour HH:mm format',
        },
      },
      closeTime: {
        type: String,
        default: '23:00',
        trim: true,
        validate: {
          validator: isValidTimeString,
          message: 'closeTime must use 24-hour HH:mm format',
        },
      },
    },
    prepLeadMinutes: {
      type: Number,
      default: 15,
      min: [5, 'Preparation lead time must be at least 5 minutes'],
      max: [120, 'Preparation lead time cannot exceed 120 minutes'],
    },
    isAcceptingOrders: {
      type: Boolean,
      default: true,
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

foodPartnerSchema.index({ foodStopId: 1, isActive: 1 });
foodPartnerSchema.index({ operatorId: 1, isActive: 1 });

module.exports = mongoose.model('FoodPartner', foodPartnerSchema);
