const mongoose = require('mongoose');

const FOOD_CATEGORIES = ['snacks', 'meals', 'beverages', 'combos'];

/**
 * FoodMenuItem Model
 * Belongs strictly to a FoodPartner; ownership is derived from the parent partner.
 */
const foodMenuItemSchema = new mongoose.Schema(
  {
    partnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FoodPartner',
      required: [true, 'Partner reference is required'],
      index: true,
    },
    name: {
      type: String,
      required: [true, 'Menu item name is required'],
      trim: true,
      minlength: [2, 'Menu item name must be at least 2 characters'],
      maxlength: [120, 'Menu item name cannot exceed 120 characters'],
    },
    description: {
      type: String,
      trim: true,
      default: '',
      maxlength: [300, 'Description cannot exceed 300 characters'],
    },
    category: {
      type: String,
      enum: FOOD_CATEGORIES,
      default: 'meals',
    },
    isVegetarian: {
      type: Boolean,
      default: true,
    },
    price: {
      type: Number,
      required: [true, 'Item price in INR is required'],
      min: [1, 'Price must be at least ₹1'],
      max: [10000, 'Price cannot exceed ₹10,000'],
    },
    isAvailable: {
      type: Boolean,
      default: true,
    },
    maxQuantityPerOrder: {
      type: Number,
      default: 5,
      min: [1, 'maxQuantityPerOrder must be at least 1'],
      max: [20, 'maxQuantityPerOrder cannot exceed 20'],
      validate: {
        validator: Number.isInteger,
        message: 'maxQuantityPerOrder must be a whole number',
      },
    },
    sortOrder: {
      type: Number,
      default: 0,
      min: [0, 'sortOrder cannot be negative'],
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

foodMenuItemSchema.index({ partnerId: 1, isActive: 1, isAvailable: 1, sortOrder: 1 });

module.exports = mongoose.model('FoodMenuItem', foodMenuItemSchema);
