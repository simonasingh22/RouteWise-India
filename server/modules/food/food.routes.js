const express = require('express');
const router = express.Router();
const {
  listFoodStops,
  createFoodStop,
  updateFoodStop,
  deactivateFoodStop,
  listFoodPartners,
  createFoodPartner,
  updateFoodPartner,
  deactivateFoodPartner,
  listPartnerMenu,
  createMenuItem,
  updateMenuItem,
  deactivateMenuItem,
  getPassengerFoodOptions,
  createPassengerFoodOrder,
  listMyFoodOrders,
  getMyFoodOrderById,
  listPartnerFoodOrders,
  updatePartnerFoodOrderStatus,
  cancelMyFoodOrder,
  recordFoodOrderPickupPayment,
  waiveFoodOrderPickupPayment,
  reconcileCancelledParentFoodOrders,
} = require('./food.controller');
const { protect, restrictTo } = require('../../middleware/auth');
const { requireOperatorCompany } = require('../../middleware/operatorAuthorization');
const { foodOrderLimiter } = require('../../middleware/sensitiveRateLimit');

/**
 * @swagger
 * tags:
 *   name: Food
 *   description: Food stop, partner, menu management, and passenger food pre-order APIs
 */

// All /api/food endpoints require authentication
router.use(protect);

// Phase 2B.3 & 2B.4 — Passenger Food Order Creation, Retrieval, & Pre-Cutoff Cancellation (owner only)
router.get('/bookings/:bookingId/options', getPassengerFoodOptions);
router.get('/orders/my-orders', listMyFoodOrders);
router.post('/orders', foodOrderLimiter, createPassengerFoodOrder);
router.get('/orders/:orderId', getMyFoodOrderById);
router.post('/orders/:orderId/cancel', cancelMyFoodOrder);

// Phase 2B.2 & 2B.4 — Admin and owning Operator food catalog, stop, and order operations APIs
router.use(requireOperatorCompany);
router.use(restrictTo('admin', 'operator'));

// Partner / Admin Food Orders Lifecycle
router.get('/orders', listPartnerFoodOrders);
router.post('/orders/reconcile', reconcileCancelledParentFoodOrders);
router.patch('/orders/:orderId/status', updatePartnerFoodOrderStatus);
router.post('/orders/:orderId/payment', recordFoodOrderPickupPayment);
router.post('/orders/:orderId/payment/waive', waiveFoodOrderPickupPayment);

// Food Stops
router.get('/stops', listFoodStops);
router.post('/stops', createFoodStop);
router.patch('/stops/:id', updateFoodStop);
router.delete('/stops/:id', deactivateFoodStop);

// Food Partners (Hybrid: Admin global/company, Operator own company)
router.get('/partners', listFoodPartners);
router.post('/partners', createFoodPartner);
router.patch('/partners/:id', updateFoodPartner);
router.delete('/partners/:id', deactivateFoodPartner);

// Menu Management (Ownership enforced via parent partner)
router.get('/partners/:partnerId/menu', listPartnerMenu);
router.post('/partners/:partnerId/menu', createMenuItem);
router.patch('/menu/:itemId', updateMenuItem);
router.delete('/menu/:itemId', deactivateMenuItem);

module.exports = router;
