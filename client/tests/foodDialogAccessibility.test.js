import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  restoreDialogFocus,
  restoreDialogFocusOnClose,
  trapDialogFocusOnKeyDown,
} from '../src/utils/foodCatalogController.js';

const readSource = (path) =>
  readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

const createFocusable = () => ({
  disabled: false,
  hidden: false,
  isConnected: true,
  getAttribute: () => null,
  getClientRects: () => [1],
  focus() {
    this.focused = true;
  },
});

describe('Phase 3B dialog accessibility behavior', () => {
  it('traps forward and reverse Tab navigation at the dialog boundaries', () => {
    const first = createFocusable();
    const last = createFocusable();
    const container = {
      ownerDocument: { activeElement: last },
      querySelectorAll: () => [first, last],
      contains: (element) => element === first || element === last,
    };
    const forwardEvent = {
      key: 'Tab',
      shiftKey: false,
      preventDefault() {
        this.prevented = true;
      },
    };
    const reverseEvent = {
      key: 'Tab',
      shiftKey: true,
      preventDefault() {
        this.prevented = true;
      },
    };

    trapDialogFocusOnKeyDown(forwardEvent, container);
    assert.equal(forwardEvent.prevented, true);
    assert.equal(first.focused, true);

    first.focused = false;
    container.ownerDocument.activeElement = first;
    trapDialogFocusOnKeyDown(reverseEvent, container);
    assert.equal(reverseEvent.prevented, true);
    assert.equal(last.focused, true);
  });

  it('focuses an otherwise empty dialog and restores to a visible fallback when its trigger vanished', () => {
    const dialog = createFocusable();
    const event = {
      key: 'Tab',
      preventDefault() {
        this.prevented = true;
      },
    };
    const container = {
      ownerDocument: { activeElement: null },
      querySelectorAll: () => [],
      focus: dialog.focus.bind(dialog),
      contains: () => false,
    };
    trapDialogFocusOnKeyDown(event, container);
    assert.equal(event.prevented, true);
    assert.equal(dialog.focused, true);

    const fallback = createFocusable();
    const detachedTrigger = { ...createFocusable(), isConnected: false };
    const restored = restoreDialogFocus(detachedTrigger, fallback);
    assert.equal(restored, fallback);
    assert.equal(fallback.focused, true);
    assert.equal(detachedTrigger.focused, undefined);

    const trigger = createFocusable();
    const triggerResult = restoreDialogFocus(trigger, fallback);
    assert.equal(triggerResult, trigger);
    assert.equal(trigger.focused, true);
  });

  it('does not steal focus on an initially closed modal and restores focus after an open-to-closed transition', () => {
    const wasOpenRef = { current: false };
    const fallback = createFocusable();
    const detachedTrigger = { ...createFocusable(), isConnected: false };

    assert.equal(
      restoreDialogFocusOnClose({
        open: false,
        wasOpenRef,
        triggerEl: detachedTrigger,
        fallbackEl: fallback,
      }),
      null
    );
    assert.equal(fallback.focused, undefined);

    restoreDialogFocusOnClose({
      open: true,
      wasOpenRef,
      triggerEl: detachedTrigger,
      fallbackEl: fallback,
    });
    assert.equal(wasOpenRef.current, true);
    assert.equal(
      restoreDialogFocusOnClose({
        open: false,
        wasOpenRef,
        triggerEl: detachedTrigger,
        fallbackEl: fallback,
      }),
      fallback
    );
    assert.equal(wasOpenRef.current, false);
    assert.equal(fallback.focused, true);
  });

  it('wires passenger dialogs to the focus trap, preserves Escape guards, and uses level-two dialog headings', () => {
    const bookingPage = readSource('pages/customer/BookingFoodOrderPage.jsx');
    const bookingsPage = readSource('pages/customer/MyBookingsPage.jsx');
    const orderDetailsPage = readSource('pages/customer/FoodOrderDetailsPage.jsx');

    assert.equal(bookingPage.includes('trapDialogFocusOnKeyDown(event, switchDialogRef.current)'), true);
    assert.equal(bookingPage.includes('trapDialogFocusOnKeyDown(event, abandonDialogRef.current)'), true);
    assert.equal(bookingPage.includes("event.key === 'Escape' && !isSubmitting"), true);
    assert.equal(bookingsPage.includes('trapDialogFocusOnKeyDown(event, cancelDialogRef.current)'), true);
    assert.equal(bookingsPage.includes("event.key === 'Escape' && !cancelling"), true);
    assert.equal(orderDetailsPage.includes('trapDialogFocusOnKeyDown(event, cancelDialogRef.current)'), true);
    assert.equal(orderDetailsPage.includes("event.key === 'Escape' && !isCancelling"), true);
    assert.equal(bookingsPage.includes('<h2 id="cancel-modal-title"'), true);
    assert.equal(orderDetailsPage.includes('<h2 id="cancel-food-order-title"'), true);
  });

  it('provides management pages a visible focus fallback for dialogs whose triggers disappear', () => {
    const pagePaths = [
      'pages/admin/FoodCatalogPage.jsx',
      'pages/admin/TripFoodConfigurationPage.jsx',
      'pages/admin/FoodOrdersOperationsPage.jsx',
    ];
    const modalPaths = [
      'components/admin/food/CatalogConfirmModal.jsx',
      'components/admin/food/FoodMenuItemForm.jsx',
      'components/admin/food/FoodStopForm.jsx',
      'components/admin/food/FoodPartnerForm.jsx',
      'components/admin/food/ManagedFoodOrderActions.jsx',
    ];

    for (const path of pagePaths) {
      assert.equal(readSource(path).includes('data-dialog-focus-fallback="true"'), true, path);
    }
    for (const path of modalPaths) {
      const source = readSource(path);
      assert.equal(source.includes('restoreDialogFocusOnClose({ open, wasOpenRef, triggerEl })'), true, path);
      assert.equal(source.includes('trapDialogFocusOnKeyDown(event, dialogRef.current)'), true, path);
    }
  });
});
