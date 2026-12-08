import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createEmptyJourneyChecklist,
  createJourneyChecklistStorageKey,
  getJourneyChecklistProgress,
  JOURNEY_CHECKLIST_ITEMS,
  loadJourneyChecklist,
  resetJourneyChecklist,
  saveJourneyChecklist,
  sanitizeJourneyChecklist,
} from '../src/utils/journeyChecklist.js';
import { deriveJourneyGuidance } from '../src/utils/journeyGuidance.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readSource = (relativePath) =>
  fs.readFileSync(path.resolve(__dirname, '../src', relativePath), 'utf8');

const USER_ID = '65f900000000000000000904';
const BOOKING_ID = '65f900000000000000000901';
const otherId = '65f900000000000000000999';

const makeStorage = (values = new Map()) => ({
  values,
  reads: 0,
  writes: 0,
  getItem(key) {
    this.reads += 1;
    return this.values.get(key) ?? null;
  },
  setItem(key, value) {
    this.writes += 1;
    this.values.set(key, value);
  },
  removeItem(key) {
    this.values.delete(key);
  },
});

const makeBooking = (overrides = {}) => ({
  _id: BOOKING_ID,
  bookingStatus: 'confirmed',
  paymentStatus: 'paid',
  boardingPoint: { pointName: 'Majestic', time: '22:00' },
  droppingPoint: { pointName: 'Dadar', time: '08:00' },
  ...overrides,
});

const makeActiveJourney = (overrides = {}) => ({
  booking: makeBooking(),
  trip: { status: 'scheduled' },
  journeyStatus: {
    key: 'upcoming',
    isActiveJourney: true,
    countdownMs: 3 * 60 * 60 * 1000,
    scheduledWindowElapsedNotice: '',
  },
  ownershipVerified: true,
  nowMs: 1000000,
  bookingFresh: true,
  tripFresh: true,
  foodOrders: [],
  foodFresh: true,
  checklist: { completed: 4, total: 4 },
  ...overrides,
});

const makeFoodOrder = (overrides = {}) => ({
  _id: 'food-1',
  status: 'accepted',
  paymentMethod: 'pay_at_pickup',
  paymentStatus: 'unpaid',
  totalAmount: 250,
  ...overrides,
});

describe('Phase 2C.4 browser-local journey checklist', () => {
  it('provides the four universal items and a conditional food item with stable IDs', () => {
    assert.deepEqual(
      JOURNEY_CHECKLIST_ITEMS.filter((item) => !item.foodOnly).map((item) => item.id),
      ['review-ticket', 'carry-identification', 'review-boarding-point', 'review-departure']
    );
    assert.equal(JOURNEY_CHECKLIST_ITEMS.find((item) => item.foodOnly).id, 'review-food-pickup');
    assert.deepEqual(Object.values(createEmptyJourneyChecklist()), [false, false, false, false, false]);
  });

  it('scopes storage by both user and booking and preserves independent records', () => {
    const key = createJourneyChecklistStorageKey(USER_ID, BOOKING_ID);
    const otherBookingKey = createJourneyChecklistStorageKey(USER_ID, otherId);
    const otherUserKey = createJourneyChecklistStorageKey(otherId, BOOKING_ID);
    assert.equal(key, `rw_journey_checklist_v1:${USER_ID}:${BOOKING_ID}`);
    assert.notEqual(key, otherBookingKey);
    assert.notEqual(key, otherUserKey);

    const storage = makeStorage();
    const items = createEmptyJourneyChecklist();
    items['review-ticket'] = true;
    assert.equal(saveJourneyChecklist(storage, key, items), true);
    assert.equal(loadJourneyChecklist(storage, key).items['review-ticket'], true);
    assert.equal(loadJourneyChecklist(storage, otherBookingKey).items['review-ticket'], false);
    assert.equal(loadJourneyChecklist(storage, otherUserKey).items['review-ticket'], false);
  });

  it('sanitizes malformed JSON, unsupported versions, unknown IDs, and non-boolean values', () => {
    const key = createJourneyChecklistStorageKey(USER_ID, BOOKING_ID);
    const storage = makeStorage(new Map([[key, '{bad json']]));
    assert.equal(loadJourneyChecklist(storage, key).items['review-ticket'], false);

    storage.values.set(key, JSON.stringify({ version: 2, items: { 'review-ticket': true } }));
    assert.equal(loadJourneyChecklist(storage, key).items['review-ticket'], false);

    const sanitized = sanitizeJourneyChecklist({
      version: 1,
      items: {
        'review-ticket': true,
        'carry-identification': 'true',
        'unrecognized-item': true,
      },
    });
    assert.equal(sanitized['review-ticket'], true);
    assert.equal(sanitized['carry-identification'], false);
    assert.equal('unrecognized-item' in sanitized, false);
  });

  it('falls back to local state when storage is unavailable or writes fail', () => {
    const key = createJourneyChecklistStorageKey(USER_ID, BOOKING_ID);
    const failingStorage = {
      getItem() {
        throw new Error('storage blocked');
      },
      setItem() {
        throw new Error('quota');
      },
      removeItem() {
        throw new Error('storage blocked');
      },
    };
    assert.equal(loadJourneyChecklist(failingStorage, key).storageAvailable, false);
    assert.equal(saveJourneyChecklist(failingStorage, key, createEmptyJourneyChecklist()), false);
    assert.equal(resetJourneyChecklist(failingStorage, key).storageAvailable, false);
  });

  it('stores only versioned recognized completion flags and resets only its own key', () => {
    const key = createJourneyChecklistStorageKey(USER_ID, BOOKING_ID);
    const unrelatedKey = 'unrelated-app-data';
    const storage = makeStorage(new Map([[unrelatedKey, 'preserve']]));
    assert.equal(
      saveJourneyChecklist(storage, key, {
        ...createEmptyJourneyChecklist(),
        'review-ticket': true,
        pnr: 'must-not-be-saved',
      }),
      true
    );
    const saved = JSON.parse(storage.values.get(key));
    assert.deepEqual(Object.keys(saved).sort(), ['items', 'version']);
    assert.deepEqual(Object.keys(saved.items).sort(), JOURNEY_CHECKLIST_ITEMS.map((item) => item.id).sort());
    assert.equal(saved.items['review-ticket'], true);
    assert.equal('pnr' in saved, false);
    resetJourneyChecklist(storage, key);
    assert.equal(storage.values.has(key), false);
    assert.equal(storage.values.get(unrelatedKey), 'preserve');
  });

  it('computes completion progress from explicit true values and preserves hidden food progress', () => {
    const items = {
      ...createEmptyJourneyChecklist(),
      'review-ticket': true,
      'review-food-pickup': true,
    };
    const universal = JOURNEY_CHECKLIST_ITEMS.filter((item) => !item.foodOnly).map((item) => item.id);
    const progress = getJourneyChecklistProgress(items, universal);
    assert.deepEqual(progress, { completed: 1, total: 4, percentage: 25 });
    assert.equal(items['review-food-pickup'], true);
    assert.equal(getJourneyChecklistProgress(items, [...universal, 'review-food-pickup']).completed, 2);
  });

  it('does not initialize or persist checklist data for a non-owner', () => {
    const source = readSource('pages/customer/JourneyCompanionPage.jsx');
    const component = readSource('components/journey/JourneyChecklist.jsx');
    assert.match(source, /ownership\.canPersistChecklist && \(/);
    assert.match(component, /if \(!canPersistChecklist \|\| !storageKey\) return null/);
    assert.match(component, /Browser storage is unavailable/);
    assert.match(component, /not synchronized across devices/);
    assert.doesNotMatch(component, /sessionStorage|document\.cookie|localStorage\.clear/);
  });
});

describe('Phase 2C.4 deterministic journey guidance and reminders', () => {
  it('gives booking and trip cancellation precedence over routine food guidance', () => {
    const ready = makeFoodOrder({ status: 'ready_for_pickup' });
    const bookingCancelled = deriveJourneyGuidance(
      makeActiveJourney({
        booking: makeBooking({ bookingStatus: 'cancelled' }),
        journeyStatus: { key: 'booking_cancelled', isActiveJourney: false },
        foodOrders: [ready],
      })
    );
    assert.equal(bookingCancelled.length, 1);
    assert.equal(bookingCancelled[0].id, 'journey-cancelled');

    const tripCancelled = deriveJourneyGuidance(
      makeActiveJourney({
        trip: { status: 'cancelled' },
        journeyStatus: { key: 'trip_cancelled', isActiveJourney: false },
        foodOrders: [ready],
      })
    );
    assert.equal(tripCancelled[0].id, 'journey-cancelled');
  });

  it('suppresses active advice for pending/failed bookings and completed journeys', () => {
    const failed = deriveJourneyGuidance(
      makeActiveJourney({
        booking: makeBooking({ bookingStatus: 'failed', paymentStatus: 'failed' }),
        journeyStatus: { key: 'booking_failed', isActiveJourney: false },
        foodOrders: [makeFoodOrder({ status: 'ready_for_pickup' })],
      })
    );
    assert.deepEqual(failed.map((item) => item.id), ['journey-not-confirmed']);

    const pending = deriveJourneyGuidance(
      makeActiveJourney({
        booking: makeBooking({ bookingStatus: 'pending', paymentStatus: 'pending' }),
        journeyStatus: { key: 'payment_pending', isActiveJourney: false },
      })
    );
    assert.equal(pending[0].id, 'journey-not-confirmed');

    const completed = deriveJourneyGuidance(
      makeActiveJourney({
        journeyStatus: { key: 'trip_completed', isActiveJourney: false },
        foodOrders: [makeFoodOrder({ status: 'ready_for_pickup' })],
        checklist: { completed: 0, total: 4 },
      })
    );
    assert.deepEqual(completed.map((item) => item.id), ['journey-completed']);
  });

  it('shows a fresh ready-for-pickup reminder without claiming the bus has arrived', () => {
    const items = deriveJourneyGuidance(
      makeActiveJourney({
        foodOrders: [makeFoodOrder({ status: 'ready_for_pickup' })],
        pickupAssociations: [],
      })
    );
    assert.equal(items[0].id, 'food-ready-food-1');
    assert.match(items[0].message, /does not indicate that the bus has reached the stop/);
    assert.equal(items[0].href, '/food-orders/food-1');
  });

  it('uses the exact 30-minute estimate boundary, reports elapsed estimates, and ignores missing times', () => {
    const association = { orderId: 'food-1', estimatedPickupMs: 2800000 };
    const approaching = deriveJourneyGuidance(
      makeActiveJourney({
        foodOrders: [makeFoodOrder()],
        pickupAssociations: [association],
      })
    );
    assert.ok(approaching.some((item) => item.id === 'food-pickup-approaching-food-1'));

    const elapsed = deriveJourneyGuidance(
      makeActiveJourney({
        nowMs: 2000000,
        foodOrders: [makeFoodOrder()],
        pickupAssociations: [{ ...association, estimatedPickupMs: 1999999 }],
      })
    );
    assert.ok(elapsed.some((item) => item.id === 'food-pickup-elapsed-food-1'));

    const missing = deriveJourneyGuidance(
      makeActiveJourney({
        pickupAssociations: [{ orderId: 'food-1', estimatedPickupMs: null }],
        foodOrders: [makeFoodOrder()],
      })
    );
    assert.equal(missing.some((item) => item.id.startsWith('food-pickup-')), false);
  });

  it('shows only genuinely unpaid pay-at-pickup orders and suppresses paid or waived orders', () => {
    const unpaid = deriveJourneyGuidance(
      makeActiveJourney({ foodOrders: [makeFoodOrder()] })
    );
    assert.ok(unpaid.some((item) => item.id === 'food-payment-food-1'));
    assert.match(unpaid.find((item) => item.id === 'food-payment-food-1').message, /₹250/);

    for (const paymentStatus of ['paid_at_pickup', 'waived', 'not_applicable']) {
      const guidance = deriveJourneyGuidance(
        makeActiveJourney({
          foodOrders: [makeFoodOrder({ paymentStatus })],
        })
      );
      assert.equal(guidance.some((item) => item.id.startsWith('food-payment-')), false);
    }

    const unknownMethod = deriveJourneyGuidance(
      makeActiveJourney({
        foodOrders: [makeFoodOrder({ paymentMethod: undefined })],
      })
    );
    assert.equal(unknownMethod.some((item) => item.id.startsWith('food-payment-')), false);
  });

  it('suppresses food reminders for stale information, non-owners, and terminal order states', () => {
    const stale = deriveJourneyGuidance(
      makeActiveJourney({
        foodFresh: false,
        foodOrders: [makeFoodOrder({ status: 'ready_for_pickup' })],
      })
    );
    assert.ok(stale.some((item) => item.id === 'food-data-stale'));
    assert.equal(stale.some((item) => item.id.startsWith('food-ready-')), false);

    const nonOwner = deriveJourneyGuidance(
      makeActiveJourney({
        ownershipVerified: false,
        foodOrders: [makeFoodOrder({ status: 'ready_for_pickup' })],
      })
    );
    assert.equal(nonOwner.some((item) => item.id.startsWith('food-')), false);

    for (const status of ['rejected', 'cancelled', 'picked_up']) {
      const guidance = deriveJourneyGuidance(
        makeActiveJourney({ foodOrders: [makeFoodOrder({ status })] })
      );
      assert.equal(guidance.some((item) => item.id.startsWith('food-')), false);
    }
  });

  it('distinguishes route-origin departure from the passenger boarding point and handles missing points', () => {
    const guidance = deriveJourneyGuidance(
      makeActiveJourney({
        journeyStatus: {
          key: 'boarding_approaching',
          isActiveJourney: true,
          countdownMs: 2 * 60 * 60 * 1000,
        },
        booking: makeBooking({ boardingPoint: null }),
      })
    );
    const departure = guidance.find((item) => item.id === 'scheduled-departure-approaching');
    assert.ok(departure);
    assert.match(departure.message, /route-origin departure time/);
    assert.ok(guidance.some((item) => item.id === 'journey-points-incomplete'));
  });

  it('reports an elapsed scheduled arrival without asserting passenger arrival', () => {
    const guidance = deriveJourneyGuidance(
      makeActiveJourney({
        journeyStatus: {
          key: 'scheduled_departure_passed',
          isActiveJourney: true,
          countdownMs: null,
          scheduledWindowElapsedNotice: 'Elapsed',
        },
      })
    );
    const elapsed = guidance.find((item) => item.id === 'scheduled-arrival-elapsed');
    assert.match(elapsed.message, /not independently verified/);
  });

  it('surfaces stale journey data and unavailable schedule status without routine advice', () => {
    const stale = deriveJourneyGuidance(
      makeActiveJourney({ bookingFresh: false, foodOrders: [makeFoodOrder({ status: 'ready_for_pickup' })] })
    );
    assert.ok(stale.some((item) => item.id === 'journey-data-stale'));
    assert.equal(stale.some((item) => item.id.startsWith('food-ready-')), false);

    const unavailable = deriveJourneyGuidance(
      makeActiveJourney({
        journeyStatus: { key: 'status_unavailable', isActiveJourney: false },
      })
    );
    assert.deepEqual(unavailable.map((item) => item.id), ['journey-status-unavailable']);
  });

  it('orders guidance deterministically, removes duplicates, and bounds output', () => {
    const journey = makeActiveJourney({
      journeyStatus: {
        key: 'boarding_approaching',
        isActiveJourney: true,
        countdownMs: 10 * 60 * 1000,
      },
      checklist: { completed: 0, total: 5 },
      foodOrders: [
        makeFoodOrder({ _id: 'ready', status: 'ready_for_pickup' }),
        makeFoodOrder({ _id: 'unpaid', status: 'accepted' }),
      ],
      pickupAssociations: [
        { orderId: 'unpaid', estimatedPickupMs: 1000000 },
        { orderId: 'unpaid', estimatedPickupMs: 1000000 },
      ],
      timeline: { segment: { status: 'invalid_order' } },
    });
    const first = deriveJourneyGuidance(journey);
    const second = deriveJourneyGuidance(journey);
    assert.deepEqual(first, second);
    assert.ok(first.length <= 6);
    assert.equal(new Set(first.map((item) => item.id)).size, first.length);
    assert.deepEqual(first.slice(0, 3).map((item) => item.priority), ['high', 'medium', 'medium']);
  });

  it('integrates checklist progress callback and renders guidance without background alerts', () => {
    const checklist = readSource('components/journey/JourneyChecklist.jsx');
    const guidance = readSource('components/journey/JourneyGuidance.jsx');
    assert.match(checklist, /onProgressChange\?\.\(progress\)/);
    assert.match(checklist, /type="checkbox"/);
    assert.match(checklist, /Reset Checklist/);
    assert.doesNotMatch(guidance, /role="alert"|role="status"|setInterval|toast/i);
    assert.doesNotMatch(guidance, /Everything is safe|Your bus is on time|definitely be ready/i);
  });
});
