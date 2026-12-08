import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ELIGIBLE_TRIP_STATUSES,
  FOOD_ORDER_STATUSES,
  MAX_FOOD_ORDER_LINES,
  getBookingFoodEligibility,
  isPartnerWindowOpen,
  canPassengerCancelFoodOrder,
  getPassengerCancelEligibility,
  getFoodOrderStatusMeta,
  buildCartIntentSignature,
  clampLineQuantity,
  canAddMenuLine,
  computeCartEstimate,
  getPartnerOrderability,
  getStopOrderability,
  filterPartnerMenuItems,
  createInitialFoodWorkspaceSelection,
  applySelectionChangeRequest,
  confirmPendingSelectionChange,
  cancelPendingSelectionChange,
  setWorkspaceCartItemQuantity,
  removeWorkspaceCartItem,
  reconcileWorkspaceWithOptions,
  buildValidatedOrderDraft,
} from '../src/utils/foodOrderHelpers.js';

const FUTURE_CUTOFF = '2026-12-08T10:00:00.000Z';
const BEFORE_CUTOFF_MS = new Date(FUTURE_CUTOFF).getTime() - 10 * 60 * 1000;
const AT_CUTOFF_MS = new Date(FUTURE_CUTOFF).getTime();

const makeOptionsFixture = () => ({
  foodPreorderEnabled: true,
  booking: { _id: 'book1', pnr: 'BUS-1234', bookingStatus: 'confirmed', paymentStatus: 'paid' },
  trip: { _id: 'trip1', status: 'scheduled', foodPreorderEnabled: true },
  stops: [
    {
      _id: 'stop1',
      stopName: 'Lonavala Bypass',
      stopOrder: 1,
      city: 'Lonavala',
      pickupInstructions: 'Counter near exit gate',
      estimatedArrivalAt: '2026-12-08T10:30:00.000Z',
      partners: [
        {
          _id: 'part1',
          name: 'Highway Kitchen',
          cutoffAt: FUTURE_CUTOFF,
          isOrderWindowOpen: true,
          prepLeadMinutes: 15,
          menuItems: [
            { _id: 'm1', name: 'Poha Plate', category: 'snacks', isVegetarian: true, price: 60, maxQuantityPerOrder: 5 },
            { _id: 'm2', name: 'Chicken Wrap', category: 'meals', isVegetarian: false, price: 149.99, maxQuantityPerOrder: 3 },
            { _id: 'm3', name: 'Veg Thali (no bool)', category: 'combos', price: 220, maxQuantityPerOrder: 4 },
            { _id: 'm4', name: 'Special Halwa', category: 'desserts', isVegetarian: true, price: 85, maxQuantityPerOrder: 2 },
          ],
        },
        {
          _id: 'part2',
          name: 'Chai Point',
          cutoffAt: FUTURE_CUTOFF,
          isOrderWindowOpen: true,
          prepLeadMinutes: 10,
          menuItems: [
            { _id: 'm5', name: 'Masala Chai', category: 'beverages', isVegetarian: true, price: 40, maxQuantityPerOrder: 10 },
          ],
        },
        {
          _id: 'partClosed',
          name: 'Closed Counter',
          cutoffAt: FUTURE_CUTOFF,
          isOrderWindowOpen: false,
          menuItems: [{ _id: 'm6', name: 'Samosa', category: 'snacks', isVegetarian: true, price: 30, maxQuantityPerOrder: 5 }],
        },
        {
          _id: 'partNoMenu',
          name: 'Empty Counter',
          cutoffAt: FUTURE_CUTOFF,
          isOrderWindowOpen: true,
          menuItems: [],
        },
      ],
    },
    {
      _id: 'stop2',
      stopName: 'Pune Expressway',
      stopOrder: 2,
      city: 'Pune',
      estimatedArrivalAt: '2026-12-08T12:00:00.000Z',
      partners: [
        {
          _id: 'part3',
          name: 'Pune Express Bites',
          cutoffAt: FUTURE_CUTOFF,
          isOrderWindowOpen: true,
          menuItems: [{ _id: 'm7', name: 'Vada Pav', category: 'snacks', isVegetarian: true, price: 50, maxQuantityPerOrder: 6 }],
        },
      ],
    },
    {
      _id: 'stopUnavailable',
      stopName: 'Empty Stop',
      stopOrder: 3,
      city: 'Satara',
      partners: [],
    },
  ],
});

describe('Phase 2B.6.2 & 2B.6.3 Passenger Food Order Helpers', () => {
  it('evaluates confirmed and paid bookings across trip states without falsely requiring foodPreorderEnabled on booking detail', () => {
    for (const status of ELIGIBLE_TRIP_STATUSES) {
      const res = getBookingFoodEligibility({
        _id: 'b1',
        bookingStatus: 'confirmed',
        paymentStatus: 'paid',
        tripId: { _id: 't1', status },
      });
      assert.equal(res.canCheckOptions, true);
      assert.equal(res.advisoryEnabled, null);
      assert.equal(res.eligibleForOrdering, true);
    }

    const explicitlyDisabled = getBookingFoodEligibility({
      _id: 'b2',
      bookingStatus: 'confirmed',
      paymentStatus: 'paid',
      tripId: { _id: 't2', status: 'scheduled', foodPreorderEnabled: false },
    });
    assert.equal(explicitlyDisabled.canCheckOptions, true);
    assert.equal(explicitlyDisabled.advisoryEnabled, false);
    assert.equal(explicitlyDisabled.eligibleForOrdering, false);
  });

  it('rejects unpaid, unconfirmed, cancelled bookings, and cancelled or completed trips cleanly', () => {
    assert.equal(getBookingFoodEligibility(null).canCheckOptions, false);
    assert.equal(
      getBookingFoodEligibility({ bookingStatus: 'pending', paymentStatus: 'paid' }).reasonCode,
      'BOOKING_NOT_CONFIRMED'
    );
    assert.equal(
      getBookingFoodEligibility({ bookingStatus: 'confirmed', paymentStatus: 'pending' }).reasonCode,
      'BOOKING_UNPAID'
    );
    assert.equal(
      getBookingFoodEligibility({ bookingStatus: 'cancelled', paymentStatus: 'refunded' }).reasonCode,
      'BOOKING_CANCELLED'
    );
    assert.equal(
      getBookingFoodEligibility({
        bookingStatus: 'confirmed',
        paymentStatus: 'paid',
        tripId: { status: 'cancelled' },
      }).reasonCode,
      'TRIP_CANCELLED'
    );
    assert.equal(
      getBookingFoodEligibility({
        bookingStatus: 'confirmed',
        paymentStatus: 'paid',
        tripId: { status: 'completed' },
      }).reasonCode,
      'TRIP_COMPLETED'
    );
  });

  it('enforces partner ordering window open, expired, exact cutoff boundary, and invalid timestamps safely', () => {
    assert.equal(
      isPartnerWindowOpen({ isOrderWindowOpen: true, cutoffAt: FUTURE_CUTOFF }, BEFORE_CUTOFF_MS),
      true
    );
    assert.equal(
      isPartnerWindowOpen({ isOrderWindowOpen: true, cutoffAt: FUTURE_CUTOFF }, AT_CUTOFF_MS),
      false
    );
    assert.equal(
      isPartnerWindowOpen({ isOrderWindowOpen: true, cutoffAt: FUTURE_CUTOFF }, AT_CUTOFF_MS + 1000),
      false
    );
    assert.equal(
      isPartnerWindowOpen({ isOrderWindowOpen: false, cutoffAt: FUTURE_CUTOFF }, BEFORE_CUTOFF_MS),
      false
    );
    assert.equal(isPartnerWindowOpen({ isOrderWindowOpen: true }, BEFORE_CUTOFF_MS), false);
    assert.equal(isPartnerWindowOpen({ isOrderWindowOpen: true, cutoffAt: 'invalid' }, BEFORE_CUTOFF_MS), false);
  });

  it('evaluates passenger cancellation eligibility across every lifecycle status, cutoff, and parent state', () => {
    assert.equal(
      canPassengerCancelFoodOrder({ status: 'pending', cutoffAt: FUTURE_CUTOFF }, BEFORE_CUTOFF_MS),
      true
    );
    assert.equal(
      canPassengerCancelFoodOrder({ status: 'accepted', cutoffAt: FUTURE_CUTOFF }, BEFORE_CUTOFF_MS),
      true
    );
    assert.equal(
      canPassengerCancelFoodOrder({ status: 'pending', cutoffAt: FUTURE_CUTOFF }, AT_CUTOFF_MS),
      false
    );
    for (const st of ['preparing', 'ready_for_pickup', 'picked_up', 'rejected', 'cancelled', 'unknown']) {
      assert.equal(canPassengerCancelFoodOrder({ status: st, cutoffAt: FUTURE_CUTOFF }, BEFORE_CUTOFF_MS), false);
    }
    assert.equal(
      getPassengerCancelEligibility(
        { status: 'pending', cutoffAt: FUTURE_CUTOFF, bookingId: { bookingStatus: 'cancelled' } },
        BEFORE_CUTOFF_MS
      ).reasonCode,
      'PARENT_BOOKING_CANCELLED'
    );
    assert.equal(
      getPassengerCancelEligibility(
        { status: 'accepted', cutoffAt: FUTURE_CUTOFF, tripId: { status: 'cancelled' } },
        BEFORE_CUTOFF_MS
      ).reasonCode,
      'PARENT_TRIP_CANCELLED'
    );
  });

  it('returns distinct status metadata and cancellation-source labels without faking completion on unknowns', () => {
    for (const status of FOOD_ORDER_STATUSES) {
      assert.equal(getFoodOrderStatusMeta(status).status, status);
    }
    assert.equal(
      getFoodOrderStatusMeta('cancelled', 'booking_cancelled').cancellationSourceLabel,
      'Auto-cancelled due to bus booking cancellation'
    );
    assert.equal(getFoodOrderStatusMeta('unexpected').isTerminal, false);
  });

  it('produces canonical cart intent signatures stable across item order and sensitive to edits', () => {
    const base = {
      bookingId: 'b1',
      foodStopId: 's1',
      partnerId: 'p1',
      items: [{ menuItemId: 'm2', quantity: 1 }, { menuItemId: 'm1', quantity: 3 }],
      specialInstructions: '  No onion  ',
    };
    const reordered = {
      ...base,
      items: [{ menuItemId: 'm1', quantity: 3 }, { menuItemId: 'm2', quantity: 1 }],
      specialInstructions: 'No onion',
    };
    assert.equal(buildCartIntentSignature(base), buildCartIntentSignature(reordered));
    assert.notEqual(buildCartIntentSignature(base), buildCartIntentSignature({ ...base, partnerId: 'p2' }));
    assert.notEqual(
      buildCartIntentSignature(base),
      buildCartIntentSignature({ ...base, specialInstructions: 'Extra spicy' })
    );
  });

  it('enforces quantity bounds, maximum 20 lines, and rejects zero/negative/non-finite prices', () => {
    assert.equal(clampLineQuantity(0, 5), 0);
    assert.equal(clampLineQuantity(-2, 5), 0);
    assert.equal(clampLineQuantity(2.7, 5), 2);
    assert.equal(clampLineQuantity(9, 5), 5);
    assert.equal(clampLineQuantity(25, 25), 20);

    const twenty = Array.from({ length: MAX_FOOD_ORDER_LINES }, (_, i) => ({ menuItemId: `i-${i}`, quantity: 1 }));
    assert.equal(canAddMenuLine(twenty, 'i-0'), true);
    assert.equal(canAddMenuLine(twenty, 'i-21'), false);

    const est = computeCartEstimate(
      [
        { menuItemId: 'm1', quantity: 2 },
        { menuItemId: 'm2', quantity: 3 },
        { menuItemId: 'subOne', quantity: 1 },
        { menuItemId: 'zero', quantity: 1 },
        { menuItemId: 'neg', quantity: 1 },
      ],
      new Map([
        ['m1', { _id: 'm1', price: 19.99, maxQuantityPerOrder: 5 }],
        ['m2', { _id: 'm2', price: 10.05, maxQuantityPerOrder: 5 }],
        ['subOne', { _id: 'subOne', price: 0.5, maxQuantityPerOrder: 5 }],
        ['zero', { _id: 'zero', price: 0, maxQuantityPerOrder: 5 }],
        ['neg', { _id: 'neg', price: -10, maxQuantityPerOrder: 5 }],
      ])
    );
    assert.equal(est.lineCount, 2);
    assert.equal(est.estimatedTotal, 70.13);
    assert.equal(est.hasInvalidLines, true);
  });

  it('handles stop/partner selection, rejects closed or menu-empty partners, and confirms cart switches safely', () => {
    const optionsData = makeOptionsFixture();
    let state = reconcileWorkspaceWithOptions(createInitialFoodWorkspaceSelection(), optionsData, BEFORE_CUTOFF_MS);
    assert.equal(state.selectedStopId, 'stop1');
    assert.equal(state.selectedPartnerId, 'part1');

    // Unavailable stop/partner rejected cleanly without clearing state
    assert.equal(getStopOrderability(optionsData.stops[2], BEFORE_CUTOFF_MS).selectable, false);
    assert.equal(getPartnerOrderability(optionsData.stops[0].partners[2], BEFORE_CUTOFF_MS).reasonCode, 'WINDOW_CLOSED');
    assert.equal(getPartnerOrderability(optionsData.stops[0].partners[3], BEFORE_CUTOFF_MS).reasonCode, 'NO_MENU_ITEMS');

    const blockedPartnerSwitch = applySelectionChangeRequest(state, {
      type: 'partner',
      targetId: 'partClosed',
      optionsData,
      now: BEFORE_CUTOFF_MS,
    });
    assert.equal(blockedPartnerSwitch.selectedPartnerId, 'part1');
    assert.ok(blockedPartnerSwitch.errorNotice.length > 0);

    // Add item from part1
    state = setWorkspaceCartItemQuantity(state, {
      menuItem: optionsData.stops[0].partners[0].menuItems[0],
      quantity: 2,
      optionsData,
      now: BEFORE_CUTOFF_MS,
    });
    assert.equal(state.cartItems.length, 1);

    // Cross-partner item rejected without adding
    const crossPartnerAdd = setWorkspaceCartItemQuantity(state, {
      menuItem: optionsData.stops[0].partners[1].menuItems[0],
      quantity: 1,
      optionsData,
      now: BEFORE_CUTOFF_MS,
    });
    assert.equal(crossPartnerAdd.cartItems.length, 1);
    assert.match(crossPartnerAdd.errorNotice, /does not belong/);

    // Request partner switch while cart non-empty -> asks confirmation; cancelling preserves cart
    const pendingPartner = applySelectionChangeRequest(state, {
      type: 'partner',
      targetId: 'part2',
      optionsData,
      now: BEFORE_CUTOFF_MS,
    });
    assert.ok(pendingPartner.pendingSelectionChange);
    assert.equal(pendingPartner.selectedPartnerId, 'part1');

    const cancelled = cancelPendingSelectionChange(pendingPartner);
    assert.equal(cancelled.pendingSelectionChange, null);
    assert.equal(cancelled.cartItems.length, 1);
    assert.equal(cancelled.selectedPartnerId, 'part1');

    // Confirming clears cart and switches partner
    const confirmedPartner = confirmPendingSelectionChange(pendingPartner);
    assert.equal(confirmedPartner.selectedPartnerId, 'part2');
    assert.equal(confirmedPartner.cartItems.length, 0);

    // Request stop switch while cart has item from part2
    state = setWorkspaceCartItemQuantity(confirmedPartner, {
      menuItem: optionsData.stops[0].partners[1].menuItems[0],
      quantity: 1,
      optionsData,
      now: BEFORE_CUTOFF_MS,
    });
    const pendingStop = applySelectionChangeRequest(state, {
      type: 'stop',
      targetId: 'stop2',
      optionsData,
      now: BEFORE_CUTOFF_MS,
    });
    assert.equal(pendingStop.pendingSelectionChange?.type, 'stop');
    const confirmedStop = confirmPendingSelectionChange(pendingStop);
    assert.equal(confirmedStop.selectedStopId, 'stop2');
    assert.equal(confirmedStop.selectedPartnerId, 'part3');
    assert.equal(confirmedStop.cartItems.length, 0);
  });

  it('enforces category filters, strict isVegetarian filtering, unknown categories, and 20-line limit in workspace cart', () => {
    const optionsData = makeOptionsFixture();
    const menu = optionsData.stops[0].partners[0].menuItems;

    assert.equal(filterPartnerMenuItems(menu, { category: 'all' }).length, 4);
    assert.equal(filterPartnerMenuItems(menu, { category: 'snacks' }).length, 1);
    // Strict boolean check: "Veg Thali (no bool)" lacks isVegetarian: true, so must NOT be assumed vegetarian
    const vegOnly = filterPartnerMenuItems(menu, { vegetarianOnly: true });
    assert.deepEqual(vegOnly.map((m) => m._id), ['m1', 'm4']);
    assert.deepEqual(
      filterPartnerMenuItems(menu, { category: 'desserts', vegetarianOnly: true }).map((m) => m._id),
      ['m4']
    );
    assert.equal(filterPartnerMenuItems(menu, { category: 'beverages', vegetarianOnly: true }).length, 0);

    // 20-line cart limit & integer validation
    const manyItems = Array.from({ length: 21 }, (_, idx) => ({
      _id: `x-${idx}`,
      name: `Item ${idx}`,
      category: 'meals',
      isVegetarian: true,
      price: 50,
      maxQuantityPerOrder: 5,
    }));
    const bigOptions = {
      foodPreorderEnabled: true,
      stops: [{ _id: 'sBig', stopName: 'Big Stop', stopOrder: 1, partners: [{ _id: 'pBig', name: 'Big Partner', cutoffAt: FUTURE_CUTOFF, isOrderWindowOpen: true, menuItems: manyItems }] }],
    };
    let s = reconcileWorkspaceWithOptions(createInitialFoodWorkspaceSelection(), bigOptions, BEFORE_CUTOFF_MS);
    for (let i = 0; i < 20; i += 1) {
      s = setWorkspaceCartItemQuantity(s, { menuItem: manyItems[i], quantity: 1, optionsData: bigOptions, now: BEFORE_CUTOFF_MS });
    }
    assert.equal(s.cartItems.length, 20);
    const overLineCap = setWorkspaceCartItemQuantity(s, { menuItem: manyItems[20], quantity: 1, optionsData: bigOptions, now: BEFORE_CUTOFF_MS });
    assert.equal(overLineCap.cartItems.length, 20);
    assert.match(overLineCap.errorNotice, /more than 20/);

    // Invalid decimal or zero price rejected cleanly
    const decimalQty = setWorkspaceCartItemQuantity(s, { menuItem: manyItems[0], quantity: 1.5, optionsData: bigOptions, now: BEFORE_CUTOFF_MS });
    assert.match(decimalQty.errorNotice, /whole integer/);
    s = removeWorkspaceCartItem(s, 'x-0');
    assert.equal(s.cartItems.length, 19);
  });

  it('handles cutoff expiration and refreshed menu reconciliation (price change, removal, lower maxQty, disabled trip/stop/partner)', () => {
    const optionsData = makeOptionsFixture();
    let state = reconcileWorkspaceWithOptions(createInitialFoodWorkspaceSelection(), optionsData, BEFORE_CUTOFF_MS);
    state = setWorkspaceCartItemQuantity(state, {
      menuItem: optionsData.stops[0].partners[0].menuItems[0], // Poha price 60, max 5
      quantity: 4,
      optionsData,
      now: BEFORE_CUTOFF_MS,
    });
    state = setWorkspaceCartItemQuantity(state, {
      menuItem: optionsData.stops[0].partners[0].menuItems[1], // Chicken Wrap price 149.99, max 3
      quantity: 1,
      optionsData,
      now: BEFORE_CUTOFF_MS,
    });

    // 1. Cutoff expires while cart is open -> cart preserved, draft becomes invalid
    const expiredDraft = buildValidatedOrderDraft(state, {
      bookingId: 'book1',
      optionsData,
      now: AT_CUTOFF_MS,
    });
    assert.equal(expiredDraft.isValid, false);
    assert.ok(expiredDraft.errors.some((e) => /closed/i.test(e)));
    assert.equal(state.cartItems.length, 2);

    // 2. Refresh updates Poha price 60 -> 75, reduces maxQty 5 -> 2 (currently qty 4), removes Chicken Wrap
    const refreshedOptions = makeOptionsFixture();
    refreshedOptions.stops[0].partners[0].menuItems = [
      { _id: 'm1', name: 'Poha Plate', category: 'snacks', isVegetarian: true, price: 75, maxQuantityPerOrder: 2 },
    ];
    const reconciled = reconcileWorkspaceWithOptions(state, refreshedOptions, BEFORE_CUTOFF_MS);
    assert.equal(reconciled.cartItems.length, 2);
    const m1Line = reconciled.cartItems.find((l) => l.menuItemId === 'm1');
    const m2Line = reconciled.cartItems.find((l) => l.menuItemId === 'm2');
    assert.equal(m1Line.unitPrice, 75);
    assert.equal(m1Line.priceChangedFrom, 60);
    assert.ok(m1Line.invalidReason, 'qty 4 > max 2 must mark m1 invalid until passenger adjusts');
    assert.ok(m2Line.invalidReason, 'removed item must stay flagged invalid rather than disappearing silently');
    assert.ok(reconciled.reconciliationNotices.length >= 3);

    const invalidDraft = buildValidatedOrderDraft(reconciled, {
      bookingId: 'book1',
      optionsData: refreshedOptions,
      now: BEFORE_CUTOFF_MS,
    });
    assert.equal(invalidDraft.isValid, false);
    assert.equal(invalidDraft.payload, null);

    // 3. Removing unavailable item and reducing Poha qty to 2 restores valid submission draft
    let fixed = removeWorkspaceCartItem(reconciled, 'm2');
    fixed = setWorkspaceCartItemQuantity(fixed, {
      menuItem: refreshedOptions.stops[0].partners[0].menuItems[0],
      quantity: 2,
      optionsData: refreshedOptions,
      now: BEFORE_CUTOFF_MS,
    });
    fixed = { ...fixed, specialInstructions: '  Extra chutney  ' };

    const validDraft = buildValidatedOrderDraft(fixed, {
      bookingId: 'book1',
      optionsData: refreshedOptions,
      now: BEFORE_CUTOFF_MS,
    });
    assert.equal(validDraft.isValid, true);
    assert.deepEqual(validDraft.payload, {
      bookingId: 'book1',
      foodStopId: 'stop1',
      partnerId: 'part1',
      items: [{ menuItemId: 'm1', quantity: 2 }],
      specialInstructions: 'Extra chutney',
      paymentMethod: 'pay_at_pickup',
    });
    assert.equal(
      validDraft.signature,
      buildCartIntentSignature(validDraft.payload)
    );

    // 4. Parent cancelled / foodPreorderEnabled false invalidates open cart without dropping items silently
    const cancelledTripReconcile = reconcileWorkspaceWithOptions(
      fixed,
      { foodPreorderEnabled: false, stops: [] },
      BEFORE_CUTOFF_MS
    );
    assert.equal(cancelledTripReconcile.stopUnavailable, true);
    assert.equal(cancelledTripReconcile.cartItems.length, 1);
    assert.ok(cancelledTripReconcile.cartItems[0].invalidReason);
  });
});
