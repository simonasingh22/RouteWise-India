import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, RefreshCw } from 'lucide-react';
import Navbar from '../../components/layout/Navbar';
import Footer from '../../components/layout/Footer';
import JourneyOverview from '../../components/journey/JourneyOverview';
import JourneyTimeline from '../../components/journey/JourneyTimeline';
import JourneyMapSection from '../../components/journey/JourneyMapSection';
import JourneyFoodSection from '../../components/journey/JourneyFoodSection';
import JourneyChecklist from '../../components/journey/JourneyChecklist';
import JourneyGuidance from '../../components/journey/JourneyGuidance';
import { useAuth } from '../../context/AuthContext';
import { getJourneyBookingById, getJourneyTripById } from '../../services/journeyApi';
import { listMyFoodOrders } from '../../services/foodApi.js';
import { createManagementAsyncCoordinator } from '../../utils/foodManagementController';
import {
  buildJourneyScopeKey,
  buildJourneyTimeline,
  classifyJourneyOwnership,
  composeJourneyRecord,
  createFocusRefreshGuard,
  deriveJourneyStatus,
  toIdString,
  isJourneyTripVerified,
} from '../../utils/journeyCompanionHelpers';
import {
  associateJourneyFoodOrdersWithTimeline,
  applyJourneyFoodOrderPage,
  getJourneyFoodOrdersForVerifiedTimeline,
  JOURNEY_FOOD_ORDERS_CHANNEL,
  JOURNEY_FOOD_ORDERS_PAGE_SIZE,
  normalizeJourneyFoodOrderPage,
} from '../../utils/journeyFoodHelpers.js';
import { deriveJourneyGuidance } from '../../utils/journeyGuidance.js';

const BOOKING_CHANNEL = 'journey-booking';
const TRIP_CHANNEL = 'journey-trip-route';
const COUNTDOWN_TICK_MS = 30000;
const FOCUS_REFRESH_COOLDOWN_MS = 30000;
const INITIAL_FOOD_ORDERS_STATE = Object.freeze({
  loading: false,
  loadingMore: false,
  orders: [],
  pagination: null,
  error: '',
  stale: false,
  freshAtMs: null,
});

export default function JourneyCompanionPage() {
  const { bookingId } = useParams();
  const { user } = useAuth();
  const userId = toIdString(user?._id);
  const operatorCompanyId = toIdString(user?.operatorId);
  const workspaceKey = buildJourneyScopeKey({
    bookingId,
    userId,
    role: user?.role,
    operatorCompanyId,
  });

  return (
    <JourneyCompanionWorkspace
      key={workspaceKey}
      bookingId={bookingId}
      user={user}
      workspaceKey={workspaceKey}
    />
  );
}

function JourneyCompanionWorkspace({ bookingId, user, workspaceKey }) {
  const userId = toIdString(user?._id);
  const userRole = typeof user?.role === 'string' ? user.role : '';
  const [coordinator] = useState(() => createManagementAsyncCoordinator(workspaceKey));
  const [focusGuard] = useState(() =>
    createFocusRefreshGuard({ minCooldownMs: FOCUS_REFRESH_COOLDOWN_MS })
  );
  const activeControllerRef = useRef(null);
  const activeFoodControllerRef = useRef(null);
  const foodRequestSequenceRef = useRef(0);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [checklistProgress, setChecklistProgress] = useState(null);
  const [state, setState] = useState({
    loadingBooking: true,
    loadingTrip: false,
    tripVerified: false,
    refreshing: false,
    booking: null,
    trip: null,
    bookingError: '',
    bookingStatusCode: null,
    tripError: '',
    refreshWarning: '',
    verifiedAtMs: null,
    foodOrders: { ...INITIAL_FOOD_ORDERS_STATE },
  });
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const clearFoodOrders = useCallback(() => {
    foodRequestSequenceRef.current += 1;
    if (activeFoodControllerRef.current) {
      activeFoodControllerRef.current.abort();
      activeFoodControllerRef.current = null;
    }
    setState((prev) => ({
      ...prev,
      foodOrders: { ...INITIAL_FOOD_ORDERS_STATE },
    }));
  }, []);

  const loadFoodOrders = useCallback(
    async ({ bookingId: requestedBookingId, userId, page = 1, append = false }) => {
      const cleanBookingId = toIdString(requestedBookingId);
      const cleanUserId = toIdString(userId);
      if (!cleanBookingId || !cleanUserId) return;

      const requestSequence = ++foodRequestSequenceRef.current;
      if (activeFoodControllerRef.current) activeFoodControllerRef.current.abort();
      const controller = new AbortController();
      activeFoodControllerRef.current = controller;

      setState((prev) => ({
        ...prev,
        foodOrders: {
          ...prev.foodOrders,
          loading: page === 1,
          loadingMore: page > 1,
          error: '',
          stale: page === 1 && prev.foodOrders.orders.length > 0,
        },
      }));

      const result = await coordinator.runRead({
        scopeKey: workspaceKey,
        channel: JOURNEY_FOOD_ORDERS_CHANNEL,
        signal: controller.signal,
        fetchFn: ({ signal }) =>
          listMyFoodOrders(
            {
              bookingId: cleanBookingId,
              page,
              limit: JOURNEY_FOOD_ORDERS_PAGE_SIZE,
            },
            { signal }
          ),
      });

      if (
        requestSequence !== foodRequestSequenceRef.current ||
        controller.signal.aborted ||
        !coordinator.isCurrent(workspaceKey)
      ) {
        return;
      }

      if (result.ok) {
        try {
          const normalized = normalizeJourneyFoodOrderPage(result.data, {
            bookingId: cleanBookingId,
            userId: cleanUserId,
          });
          if (normalized.pagination.page !== page) {
            throw new Error('Food order page did not match the requested page.');
          }
          setState((prev) => ({
            ...prev,
            foodOrders: {
              loading: false,
              loadingMore: false,
              orders: applyJourneyFoodOrderPage(
                prev.foodOrders.orders,
                normalized.orders,
                { append }
              ),
              pagination: normalized.pagination,
              error: '',
              stale: false,
              freshAtMs: Date.now(),
            },
          }));
        } catch (error) {
          setState((prev) => ({
            ...prev,
            foodOrders: {
              ...prev.foodOrders,
              loading: false,
              loadingMore: false,
              error: error.message || 'Food order information could not be verified.',
              stale: prev.foodOrders.orders.length > 0,
            },
          }));
        }
        return;
      }

      if (result.kind === 'error') {
        setState((prev) => ({
          ...prev,
          foodOrders: {
            ...prev.foodOrders,
            loading: false,
            loadingMore: false,
            error: result.message || 'Food orders could not be loaded.',
            stale: prev.foodOrders.orders.length > 0,
          },
        }));
      }
    },
    [coordinator, workspaceKey]
  );

  const loadTripDetails = useCallback(
    async ({ tripId, expectedRouteId = '', signal }) => {
      const cleanTripId = toIdString(tripId);
      if (!cleanTripId) {
        setState((prev) => ({
          ...prev,
          loadingTrip: false,
          tripVerified: false,
          tripError: 'Associated trip reference is missing.',
        }));
        return;
      }

      setState((prev) => ({
        ...prev,
        loadingTrip: true,
        tripVerified: false,
        tripError: '',
      }));

      const tripRes = await coordinator.runRead({
        scopeKey: workspaceKey,
        channel: TRIP_CHANNEL,
        signal,
        fetchFn: ({ signal: reqSignal }) => getJourneyTripById(cleanTripId, { signal: reqSignal }),
      });

      if (tripRes.ok) {
        const fetchedTrip = tripRes.data?.trip || null;
        if (!fetchedTrip || toIdString(fetchedTrip._id) !== cleanTripId) {
          setState((prev) => ({
            ...prev,
            loadingTrip: false,
            tripVerified: false,
            tripError: 'Schedule details did not match the associated trip and were withheld.',
          }));
          return;
        }
        const fetchedRouteId = toIdString(fetchedTrip?.routeId);
        if (expectedRouteId && fetchedRouteId && fetchedRouteId !== expectedRouteId) {
          setState((prev) => ({
            ...prev,
            loadingTrip: false,
            tripVerified: false,
            tripError:
              'Schedule route details did not match the booking route and were withheld.',
          }));
          return;
        }

        setState((prev) => {
          const currentBookingTripId = toIdString(prev.booking?.tripId);
          if (currentBookingTripId !== cleanTripId) {
            return {
              ...prev,
              loadingTrip: false,
              tripVerified: false,
              tripError: 'The booking trip changed before schedule verification completed.',
            };
          }
          return {
            ...prev,
            loadingTrip: false,
            trip: fetchedTrip,
            tripVerified: true,
            tripError: '',
          };
        });
        return;
      }

      if (tripRes.kind === 'error' && coordinator.isCurrent(workspaceKey)) {
        setState((prev) => ({
          ...prev,
          loadingTrip: false,
          tripVerified: false,
          tripError:
            tripRes.message ||
            'Additional trip & route schedule details could not be loaded right now.',
        }));
        return;
      }

      if (!tripRes.supersededByNewerRead && coordinator.isCurrent(workspaceKey)) {
        setState((prev) => ({
          ...prev,
          loadingTrip: false,
          tripVerified: false,
          tripError: 'The schedule refresh was interrupted. Retry to verify current trip details.',
        }));
      }
    },
    [workspaceKey, coordinator]
  );

  const loadJourney = useCallback(
    async ({ isManualRefresh = false, skipInitialSetState = false } = {}) => {
      if (!focusGuard.begin(Date.now()) && isManualRefresh) {
        return;
      }

      if (activeControllerRef.current) {
        activeControllerRef.current.abort();
      }
      const controller = new AbortController();
      activeControllerRef.current = controller;

      try {
        setState((prev) => ({
          ...prev,
          tripVerified: false,
          ...(skipInitialSetState
            ? {}
            : {
                loadingBooking: !isManualRefresh && !prev.booking,
                refreshing: isManualRefresh,
                bookingError: isManualRefresh ? prev.bookingError : '',
                refreshWarning: isManualRefresh ? '' : prev.refreshWarning,
              }),
        }));

        const bookingRes = await coordinator.runRead({
          scopeKey: workspaceKey,
          channel: BOOKING_CHANNEL,
          signal: controller.signal,
          fetchFn: ({ signal: reqSignal }) =>
            getJourneyBookingById(bookingId, { signal: reqSignal }),
        });

        if (bookingRes.ok) {
          const fetchedBooking = bookingRes.data?.booking || null;
          const nextTripId = toIdString(fetchedBooking?.tripId);
          const expectedRouteId = toIdString(fetchedBooking?.routeId);
          const previousBooking = stateRef.current.booking;
          const previousBookingId = toIdString(previousBooking?._id);
          const previousTripId = toIdString(previousBooking?.tripId);
          const tripChanged =
            previousBookingId === toIdString(fetchedBooking?._id) &&
            Boolean(previousTripId && nextTripId && previousTripId !== nextTripId);
          const fetchedOwnership = classifyJourneyOwnership(fetchedBooking, {
            _id: userId,
            role: userRole,
          });
          const verifiedTime = Date.now();
          setNowMs(verifiedTime);

          setState((prev) => {
            return {
              ...prev,
              loadingBooking: false,
              refreshing: false,
              tripVerified: false,
              booking: fetchedBooking,
              trip: tripChanged ? null : prev.trip,
              bookingError: '',
              bookingStatusCode: 200,
              refreshWarning: '',
              verifiedAtMs: verifiedTime,
            };
          });

          if (tripChanged || !fetchedOwnership.canAccessPassengerFood) {
            clearFoodOrders();
          }
          const foodRefresh = fetchedOwnership.isOwner
            ? loadFoodOrders({
              bookingId: toIdString(fetchedBooking?._id),
              userId,
              page: 1,
              append: false,
            })
            : Promise.resolve();

          await Promise.all([
            foodRefresh,
            loadTripDetails({
              tripId: nextTripId,
              expectedRouteId,
              signal: controller.signal,
            }),
          ]);
          return;
        }

        if (bookingRes.kind === 'error' && coordinator.isCurrent(workspaceKey)) {
          const errStatus = bookingRes.status ?? null;
          const accessRevoked = errStatus === 400 || errStatus === 403 || errStatus === 404;

          setState((prev) => ({
            ...prev,
            loadingBooking: false,
            refreshing: false,
            tripVerified: false,
            booking: accessRevoked ? null : prev.booking,
            trip: accessRevoked ? null : prev.trip,
            bookingError:
              accessRevoked || !prev.booking
                ? bookingRes.message || 'Unable to load booking details.'
                : '',
            bookingStatusCode: errStatus ?? prev.bookingStatusCode,
            refreshWarning:
              !accessRevoked && prev.booking
                ? `Refresh failed (${bookingRes.message || 'network error'}). Showing previously loaded details, which may be outdated.`
                : '',
            foodOrders:
              accessRevoked
                ? { ...INITIAL_FOOD_ORDERS_STATE }
                : prev.foodOrders.orders.length > 0
                  ? { ...prev.foodOrders, stale: true }
                  : prev.foodOrders,
          }));
          if (accessRevoked) clearFoodOrders();
          return;
        }

        if (!bookingRes.supersededByNewerRead && coordinator.isCurrent(workspaceKey)) {
          setState((prev) => ({
            ...prev,
            loadingBooking: false,
            refreshing: false,
            tripVerified: false,
          }));
        }
      } finally {
        focusGuard.end();
      }
    },
    [bookingId, workspaceKey, coordinator, focusGuard, loadTripDetails, userId, userRole, clearFoodOrders, loadFoodOrders]
  );

  // Initial mount & StrictMode lifecycle
  useEffect(() => {
    coordinator.activate(workspaceKey);
    focusGuard.setMounted(true);

    void Promise.resolve().then(() =>
      loadJourney({ isManualRefresh: false, skipInitialSetState: true })
    );

    return () => {
      focusGuard.setMounted(false);
      coordinator.deactivate();
      if (activeControllerRef.current) {
        activeControllerRef.current.abort();
        activeControllerRef.current = null;
      }
      if (activeFoodControllerRef.current) {
        activeFoodControllerRef.current.abort();
        activeFoodControllerRef.current = null;
      }
    };
  }, [workspaceKey, coordinator, focusGuard, loadJourney]);

  const composed = useMemo(
    () =>
      composeJourneyRecord({
        booking: state.booking,
        trip: state.trip,
        expectedBookingId: bookingId,
      }),
    [state.booking, state.trip, bookingId]
  );

  const ownership = useMemo(
    () => classifyJourneyOwnership(composed.booking, { _id: userId, role: userRole }),
    [composed.booking, userId, userRole]
  );

  const tripVerified = isJourneyTripVerified(state);
  const statusTrip = tripVerified
    ? composed.trip
    : composed.booking?.tripId && typeof composed.booking.tripId === 'object'
      ? composed.booking.tripId
      : null;
  const journeyStatus = useMemo(
    () =>
      deriveJourneyStatus({
        booking: composed.booking,
        trip: statusTrip,
        tripVerified,
        nowMs,
      }),
    [composed.booking, statusTrip, tripVerified, nowMs]
  );

  const baseTimeline = useMemo(
    () =>
      composed.booking
        ? buildJourneyTimeline({
            booking: composed.booking,
            trip: composed.trip,
            route: composed.route,
            journeyStatus,
          })
        : null,
    [composed.booking, composed.trip, composed.route, journeyStatus]
  );

  const foodAssociations = useMemo(
    () =>
      associateJourneyFoodOrdersWithTimeline({
        orders: getJourneyFoodOrdersForVerifiedTimeline({
          orders: state.foodOrders.orders,
          isOwner: ownership.isOwner,
          tripVerified,
          journeyActive: journeyStatus.isActiveJourney,
          foodStale: state.foodOrders.stale,
        }),
        timeline: baseTimeline,
        bookingTripId: toIdString(composed.booking?.tripId),
      }),
    [
      ownership.isOwner,
      tripVerified,
      journeyStatus.isActiveJourney,
      state.foodOrders.orders,
      state.foodOrders.stale,
      baseTimeline,
      composed.booking,
    ]
  );

  const timeline = useMemo(
    () =>
      composed.booking && foodAssociations.markers.length
        ? buildJourneyTimeline({
            booking: composed.booking,
            trip: composed.trip,
            route: composed.route,
            journeyStatus,
            foodStopMarkers: foodAssociations.markers,
          })
        : baseTimeline,
    [
      composed.booking,
      composed.trip,
      composed.route,
      journeyStatus,
      foodAssociations.markers,
      baseTimeline,
    ]
  );

  const guidance = useMemo(
    () =>
      deriveJourneyGuidance({
        booking: composed.booking,
        trip: statusTrip,
        journeyStatus,
        ownershipVerified: ownership.isOwner,
        nowMs,
        bookingFresh: !state.refreshWarning && !state.loadingBooking && !state.refreshing,
        tripFresh: tripVerified,
        foodOrders: state.foodOrders.orders,
        foodFresh: Boolean(state.foodOrders.freshAtMs && !state.foodOrders.stale),
        checklist: checklistProgress,
        timeline,
        pickupAssociations: foodAssociations.associations,
      }),
    [
      composed.booking,
      statusTrip,
      journeyStatus,
      ownership.isOwner,
      nowMs,
      state.refreshWarning,
      state.loadingBooking,
      state.refreshing,
      tripVerified,
      state.foodOrders,
      checklistProgress,
      timeline,
      foodAssociations.associations,
    ]
  );

  const handleLoadMoreFoodOrders = () => {
    const pagination = stateRef.current.foodOrders.pagination;
    if (!ownership.isOwner || !pagination) return;
    const nextPage = Number(pagination.page) + 1;
    if (nextPage <= Number(pagination.totalPages)) {
      void loadFoodOrders({
        bookingId: toIdString(composed.booking?._id),
        userId,
        page: nextPage,
        append: true,
      });
    }
  };

  // Lightweight 30s local clock + guarded focus/visibility refresh for active journeys
  useEffect(() => {
    const syncClockAndMaybeRefresh = () => {
      const currentMs = Date.now();
      setNowMs(currentMs);

      const isVisible =
        typeof document === 'undefined' ? true : !document.hidden;
      const isEligibleActive = Boolean(
        composed.booking && !state.loadingBooking && journeyStatus.isActiveJourney
      );

      if (
        focusGuard.canTriggerAutoRefresh({
          nowMs: currentMs,
          isVisible,
          isEligibleActive,
        })
      ) {
        void loadJourney({ isManualRefresh: true });
      }
    };

    const intervalId = setInterval(() => {
      setNowMs(Date.now());
    }, COUNTDOWN_TICK_MS);

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        syncClockAndMaybeRefresh();
      }
    };

    window.addEventListener('focus', syncClockAndMaybeRefresh);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      clearInterval(intervalId);
      window.removeEventListener('focus', syncClockAndMaybeRefresh);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [
    composed.booking,
    state.loadingBooking,
    journeyStatus.isActiveJourney,
    focusGuard,
    loadJourney,
    ownership.isOwner,
  ]);

  const isNotFoundOrForbidden =
    state.bookingStatusCode === 400 ||
    state.bookingStatusCode === 403 ||
    state.bookingStatusCode === 404;
  const tripWarning = state.tripError || (
    composed.booking && !tripVerified
      ? state.loadingTrip || state.loadingBooking || state.refreshing
        ? 'Trip schedule is being revalidated. Previously loaded schedule details are unverified.'
        : 'Trip schedule could not be verified. Previously loaded schedule details are unverified.'
      : ''
  );

  const handleRetryTrip = () => {
    const tripId = toIdString(composed.booking?.tripId);
    const expectedRouteId = toIdString(composed.booking?.routeId);
    if (!tripId) return;
    if (activeControllerRef.current) {
      activeControllerRef.current.abort();
    }
    const controller = new AbortController();
    activeControllerRef.current = controller;
    loadTripDetails({ tripId, expectedRouteId, signal: controller.signal });
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--color-bg-primary)' }}>
      <Navbar />

      <main className="container" style={{ padding: '2.25rem 1.5rem', flex: 1, maxWidth: '1080px' }}>
        {state.loadingBooking ? (
          <div
            role="status"
            style={{
              textAlign: 'center',
              padding: '4rem 1.5rem',
              background: 'var(--color-bg-secondary)',
              border: '1px solid var(--color-border)',
              borderRadius: 'var(--radius-xl)',
            }}
          >
            <div className="spinner" style={{ margin: '0 auto 1rem' }} aria-hidden="true" />
            <p style={{ color: 'var(--color-text-secondary)', margin: 0 }}>
              Loading your journey overview...
            </p>
          </div>
        ) : state.bookingError || !composed.booking ? (
          <section
            aria-labelledby="journey-error-heading"
            role="alert"
            className="card"
            style={{ background: 'var(--color-bg-secondary)', textAlign: 'center', padding: '3rem 1.5rem' }}
          >
            <AlertCircle
              size={36}
              color={isNotFoundOrForbidden ? 'var(--color-accent-gold)' : '#f87171'}
              style={{ margin: '0 auto 0.85rem' }}
              aria-hidden="true"
            />
            <h1 id="journey-error-heading" style={{ fontSize: '1.45rem', fontWeight: 700, marginBottom: '0.5rem' }}>
              {isNotFoundOrForbidden
                ? 'Booking Not Found or Inaccessible'
                : 'Unable to Load Journey Details'}
            </h1>
            <p style={{ color: 'var(--color-text-secondary)', maxWidth: '480px', margin: '0 auto 1.5rem', fontSize: '0.92rem' }}>
              {isNotFoundOrForbidden
                ? 'This booking could not be found under your account permissions.'
                : state.bookingError || 'A temporary error prevented loading your journey overview.'}
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
              {!isNotFoundOrForbidden && (
                <button
                  type="button"
                  onClick={() => loadJourney({ isManualRefresh: false })}
                  className="btn btn-primary btn-sm"
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  Retry
                </button>
              )}
              <Link to="/my-bookings" className="btn btn-secondary btn-sm">
                <ArrowLeft size={14} aria-hidden="true" />
                Back to My Bookings
              </Link>
            </div>
          </section>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
            <JourneyOverview
              booking={composed.booking}
              trip={composed.trip}
              route={composed.route}
              bus={composed.bus}
              operator={composed.operator}
              journeyStatus={journeyStatus}
              ownership={ownership}
              refreshing={state.refreshing || state.loadingTrip}
              refreshWarning={state.refreshWarning}
              tripWarning={tripWarning}
              verifiedAtMs={state.verifiedAtMs}
              onRefresh={() => loadJourney({ isManualRefresh: true })}
              onRetryTrip={
                state.tripError && !state.refreshWarning
                  ? handleRetryTrip
                  : undefined
              }
            />

            <JourneyGuidance items={guidance} />

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                gap: '1.5rem',
                alignItems: 'start',
              }}
            >
              <JourneyTimeline
                timeline={timeline}
                journeyStatus={journeyStatus}
                loadingTrip={state.loadingTrip}
                tripError={state.tripError}
                tripVerified={tripVerified}
              />
              <JourneyFoodSection
                booking={composed.booking}
                trip={tripVerified ? composed.trip : null}
                tripStale={!tripVerified}
                journeyStatus={journeyStatus}
                ownershipVerified={ownership.isOwner}
                ordersState={state.foodOrders}
                associations={foodAssociations.associations}
                journeyRefreshing={state.refreshing || state.loadingBooking || state.loadingTrip}
                onRefresh={() =>
                  loadFoodOrders({
                    bookingId: toIdString(composed.booking?._id),
                    userId,
                    page: 1,
                    append: false,
                  })
                }
                onLoadMore={handleLoadMoreFoodOrders}
              />
              {ownership.canPersistChecklist && (
                <JourneyChecklist
                  key={`${userId}:${toIdString(composed.booking?._id)}`}
                  userId={userId}
                  bookingId={toIdString(composed.booking?._id)}
                  canPersistChecklist={ownership.canPersistChecklist}
                  editable={journeyStatus.isActiveJourney}
                  hasFoodOrders={state.foodOrders.orders.length > 0}
                  onProgressChange={setChecklistProgress}
                />
              )}
              <JourneyMapSection route={composed.route} />
            </div>
          </div>
        )}
      </main>

      <Footer />
    </div>
  );
}
