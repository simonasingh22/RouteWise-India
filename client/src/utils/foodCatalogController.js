import { toIdString } from './foodOrderHelpers.js';
import {
  getPartnerOwnershipInfo,
  getUserOperatorCompanyId,
  normalizeManagementPagination,
} from './foodManagementHelpers.js';

export const buildCatalogScopeKey = (user) => {
  const uid = toIdString(user?._id) || 'anon';
  const role = user?.role || 'none';
  const opId = getUserOperatorCompanyId(user) || 'all';
  return `${uid}:${role}:${opId}`;
};

export const isUncertainMutationFailure = (resultOrErr) => {
  const status = resultOrErr?.status ?? null;
  const msg = String(resultOrErr?.message || '');
  if (status === null || status === undefined) return true;
  if (typeof status === 'number' && status >= 500) return true;
  if (/unexpected server response format/i.test(msg)) return true;
  return false;
};

export const resolvePostMutationPage = (currentPage, pagination) => {
  const safePage = Number.isInteger(currentPage) && currentPage >= 1 ? currentPage : 1;
  const norm = normalizeManagementPagination(pagination);
  if (norm.total === 0 || norm.totalPages === 0) return 1;
  return Math.min(safePage, norm.totalPages);
};

export const mergeUniqueById = (existing = [], incoming = []) => {
  const seen = new Set();
  const merged = [];
  for (const item of [...existing, ...incoming]) {
    const id = toIdString(item?._id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    merged.push(item);
  }
  return merged;
};

/**
 * Derive authorized routes for FoodStop creation/filtering:
 * - Admin sees all loaded routes.
 * - Operator prioritizes routes served by their company trips (while backend remains authoritative).
 */
export const annotateRoutesForUser = (routes = [], user = null, operatorTrips = []) => {
  const safeRoutes = Array.isArray(routes) ? routes : [];
  if (user?.role !== 'operator') {
    return safeRoutes.map((route) => ({ ...route, operatorAuthorized: true }));
  }

  const tripRouteIds = new Set(
    (Array.isArray(operatorTrips) ? operatorTrips : [])
      .map((t) => toIdString(t?.routeId))
      .filter(Boolean)
  );

  return safeRoutes.map((route) => ({
    ...route,
    operatorAuthorized: tripRouteIds.has(toIdString(route?._id)),
  }));
};

export const filterMenuItemsLocally = (menuItems = [], category = 'all') => {
  const cleanCat = typeof category === 'string' ? category.trim().toLowerCase() : 'all';
  const list = Array.isArray(menuItems) ? menuItems : [];
  if (!cleanCat || cleanCat === 'all') return list;
  return list.filter(
    (item) =>
      item &&
      typeof item.category === 'string' &&
      item.category.trim().toLowerCase() === cleanCat
  );
};

/**
 * Coordinates a catalog mutation (Stop, Partner, Menu) through `coordinator`
 * followed by an authoritative list refresh, explicitly separating:
 * - mutation failure vs uncertain mutation outcome vs
 * - mutation succeeded + refresh succeeded vs mutation succeeded + refresh failed.
 */
export const executeCatalogMutationAndRefresh = async ({
  coordinator,
  lockKey,
  scopeKey,
  refreshChannel = '__default__',
  mutateFn,
  refreshFn,
  isUncertainCheck = isUncertainMutationFailure,
}) => {
  if (!coordinator || typeof coordinator.runMutation !== 'function') {
    throw new Error('Management coordinator is required.');
  }

  const mutRes = await coordinator.runMutation({
    lockKey,
    scopeKey,
    mutateFn,
  });

  if (mutRes.kind === 'blocked_in_flight' || mutRes.kind === 'stale_scope') {
    return {
      ok: false,
      kind: mutRes.kind,
      mutationCommitted: false,
      uncertainOutcome: false,
      refreshed: false,
    };
  }

  if (!mutRes.ok) {
    const uncertainOutcome = isUncertainCheck(mutRes);
    return {
      ok: false,
      kind: 'mutation_error',
      mutationCommitted: false,
      uncertainOutcome,
      refreshed: false,
      status: mutRes.status ?? null,
      message: mutRes.message || 'Mutation request failed.',
    };
  }

  let refreshed = false;
  let refreshData = null;
  let refreshError = '';

  if (typeof refreshFn === 'function') {
    const readRes = await coordinator.runRead({
      scopeKey,
      channel: refreshChannel,
      fetchFn: refreshFn,
    });
    if (readRes.kind === 'stale' && !coordinator.isCurrent(scopeKey)) {
      return {
        ok: true,
        kind: 'stale_scope',
        mutationCommitted: true,
        uncertainOutcome: false,
        refreshed: false,
        data: mutRes.data,
        message: mutRes.message,
      };
    }
    if (readRes.ok) {
      refreshed = true;
      refreshData = readRes.data;
    } else if (readRes.kind === 'error') {
      refreshError =
        readRes.message || 'Saved successfully, but failed to refresh the list.';
    }
  }

  return {
    ok: true,
    kind: 'committed',
    mutationCommitted: true,
    uncertainOutcome: false,
    refreshed,
    refreshData,
    refreshError,
    data: mutRes.data,
    message: mutRes.message,
  };
};

export const formatOwnershipBadge = (partner) => {
  const info = getPartnerOwnershipInfo(partner);
  if (info.kind === 'platform') {
    return { label: 'Platform-Wide', badgeClass: 'badge-gold' };
  }
  if (info.kind === 'operator') {
    return {
      label: info.operatorName || 'Operator Company',
      badgeClass: 'badge-green',
    };
  }
  return { label: 'Ownership Unknown', badgeClass: 'badge-red' };
};

export const trapDialogFocusOnKeyDown = (event, containerEl) => {
  if (event.key !== 'Tab' || !containerEl) return;
  const focusable = Array.from(
    containerEl.querySelectorAll(
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((element) => {
    if (
      element.disabled ||
      element.hidden ||
      element.getAttribute('aria-hidden') === 'true' ||
      element.isConnected === false
    ) {
      return false;
    }
    const style =
      typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
        ? window.getComputedStyle(element)
        : null;
    return !style || (style.display !== 'none' && style.visibility !== 'hidden');
  });
  const activeElement =
    containerEl.ownerDocument?.activeElement ||
    (typeof document !== 'undefined' ? document.activeElement : null);
  if (focusable.length === 0) {
    event.preventDefault();
    containerEl.focus?.();
    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const focusIsInside = containerEl.contains?.(activeElement) ?? false;
  if (!focusIsInside) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && activeElement === last) {
    event.preventDefault();
    first.focus();
  }
};

const isUsableFocusTarget = (element) => {
  if (
    !element ||
    typeof element.focus !== 'function' ||
    element.isConnected === false ||
    element.disabled ||
    element.hidden ||
    element.getAttribute?.('aria-hidden') === 'true'
  ) {
    return false;
  }
  const rects = element.getClientRects?.();
  return !rects || rects.length > 0;
};

export const restoreDialogFocus = (triggerEl, fallbackEl = null) => {
  let pageFallback = fallbackEl;
  if (!isUsableFocusTarget(pageFallback) && typeof document !== 'undefined') {
    pageFallback = document.querySelector('[data-dialog-focus-fallback]');
  }
  const target = isUsableFocusTarget(triggerEl)
    ? triggerEl
    : isUsableFocusTarget(pageFallback)
      ? pageFallback
      : null;
  target?.focus();
  return target;
};

export const restoreDialogFocusOnClose = ({
  open,
  wasOpenRef,
  triggerEl,
  fallbackEl = null,
}) => {
  if (open) {
    wasOpenRef.current = true;
    return null;
  }
  if (!wasOpenRef.current) return null;
  wasOpenRef.current = false;
  return restoreDialogFocus(triggerEl, fallbackEl);
};
