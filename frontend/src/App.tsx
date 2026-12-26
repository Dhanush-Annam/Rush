import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  BookOpen,
  LogOut,
  Menu,
  PlusSquare,
  RefreshCw,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import { ApiError, api, clearLegacyStoredToken, hasSessionCookie } from './api';
import { nextSseReconnectDelayMs, shouldReconnectSse } from './sse';
import { ArchitectureView } from './components/ArchitectureView';
import { AuthModal } from './components/AuthModal';
import { ChaosLabView } from './components/ChaosLabView';
import { EventDetailView } from './components/EventDetailView';
import { EventsCatalogView } from './components/EventsCatalogView';
import { Footer } from './components/Footer';
import { OpsLedgerView } from './components/OpsLedgerView';
import { OrganizerView } from './components/OrganizerView';
import { TicketsView } from './components/TicketsView';
import { VenueBookingView } from './components/VenueBookingView';
import { buildPath, parseRoute } from './router';
import type {
  AppView,
  EventMetricsSnapshot,
  EventSummary,
  PlatformOverview,
  SeatView,
  UserView,
} from './types';

const CONSOLE_VIEWS = new Set<AppView>(['chaos', 'ops', 'organizer']);

interface PendingAuthNav {
  view: AppView;
  eventId?: string;
}

export function App() {
  const initialRoute = parseRoute(window.location.pathname);
  const [view, setView] = useState<AppView>(initialRoute.view);
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [stats, setStats] = useState<PlatformOverview | null>(null);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState(initialRoute.eventId ?? '');
  const [seats, setSeats] = useState<SeatView[]>([]);
  const [seatsLoading, setSeatsLoading] = useState(false);
  const [seatsError, setSeatsError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<EventMetricsSnapshot | null>(null);
  const [liveFeed, setLiveFeed] = useState<{ id: number; seatId: string; status: string; ts: string }[]>([]);
  const [queueSignal, setQueueSignal] = useState(0);
  const [sseState, setSseState] = useState<'connected' | 'syncing' | 'offline'>('syncing');
  const [sseRetryKey, setSseRetryKey] = useState(0);
  const [user, setUser] = useState<UserView | null>(null);
  const [ticketsPollAt, setTicketsPollAt] = useState(0);
  const [highlightReservationId, setHighlightReservationId] = useState<string | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [pendingAuthNav, setPendingAuthNav] = useState<PendingAuthNav | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const metricsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeUserId = user?.email ?? 'guest-demo';
  const isConsoleMode = CONSOLE_VIEWS.has(view);
  const isAdmin = user?.role === 'ADMIN';
  const isBookingStep = view === 'booking';

  const navigate = useCallback((nextView: AppView, eventId?: string, replace = false) => {
    setView(nextView);
    setMobileMenuOpen(false);
    const resolvedEventId =
      eventId ?? (nextView === 'booking' || nextView === 'event-detail' ? selectedEventId : undefined);
    const targetPath = buildPath(nextView, resolvedEventId);
    if (window.location.pathname !== targetPath) {
      if (replace) {
        window.history.replaceState({}, '', targetPath);
      } else {
        window.history.pushState({}, '', targetPath);
      }
    }
    if (!replace) {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [selectedEventId]);

  useEffect(() => {
    const onPopState = () => {
      const route = parseRoute(window.location.pathname);
      setView(route.view);
      setMobileMenuOpen(false);
      if (route.eventId) {
        setSelectedEventId(route.eventId);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    clearLegacyStoredToken();
    if (hasSessionCookie()) {
      api.me().then(setUser).catch(() => setUser(null));
    }
  }, []);

  const loadEvents = useCallback(async () => {
    setEventsLoading(true);
    setEventsError(null);
    try {
      const [list, overview] = await Promise.all([
        api.listEvents(),
        api.getPlatformOverview().catch(() => null),
      ]);
      setEvents(list);
      if (overview) setStats(overview);
      setSelectedEventId((prev) => {
        if (prev && list.some((e) => e.id === prev)) return prev;
        const flagship =
          list.find((e) => e.slug === 'city-lights-live') ??
          list.find((e) => e.status === 'LIVE') ??
          list[0];
        return flagship?.id || '';
      });
    } catch (err) {
      const msg = err instanceof ApiError ? err.displayMessage : 'Unable to load upcoming events.';
      setEventsError(msg);
    } finally {
      setEventsLoading(false);
    }
  }, []);

  const loadEventData = useCallback(async (eventId: string, showSpinner = false) => {
    if (!eventId) return;
    if (showSpinner) setSeatsLoading(true);
    setSeatsError(null);
    try {
      const [seatList, metricSnap] = await Promise.all([
        api.listSeats(eventId),
        api.getMetrics(eventId),
      ]);
      setSeats(seatList);
      setMetrics(metricSnap);
    } catch (err) {
      const msg = err instanceof ApiError ? err.displayMessage : 'Unable to load seat availability.';
      setSeatsError(msg);
      throw err;
    } finally {
      if (showSpinner) setSeatsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  const scheduleMetricsRefresh = useCallback((eventId: string) => {
    if (metricsTimerRef.current) return;
    metricsTimerRef.current = setTimeout(() => {
      metricsTimerRef.current = null;
      api.getMetrics(eventId).then(setMetrics).catch(() => {});
      api.getPlatformOverview().then(setStats).catch(() => {});
    }, 350);
  }, []);

  useEffect(() => {
    if (!selectedEventId) return;
    loadEventData(selectedEventId, true).catch(() => {
      // seatsError is already populated for inline retry UX
    });

    // Keep SSE stream open only on live box-office views to avoid idle connections in Console/case-study views.
    if (view !== 'events' && view !== 'event-detail' && view !== 'booking') {
      return;
    }

    let disposed = false;
    let activeSource: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let hasConnectedOnce = false;

    const clearReconnectTimer = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const closeSource = () => {
      if (activeSource) {
        activeSource.close();
        activeSource = null;
      }
    };

    const refetchAuthoritativeState = () => {
      loadEventData(selectedEventId).catch(() => {});
      setQueueSignal((n) => n + 1);
      api.getPlatformOverview().then(setStats).catch(() => {});
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer) return;
      if (!shouldReconnectSse(attempt, document.hidden)) {
        setSseState(document.hidden ? 'syncing' : 'offline');
        return;
      }
      const delay = nextSseReconnectDelayMs(attempt);
      attempt += 1;
      setSseState('syncing');
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!disposed && !document.hidden) {
          connect();
        }
      }, delay);
    };

    const connect = () => {
      if (disposed || document.hidden) return;
      closeSource();
      clearReconnectTimer();

      const es = new EventSource(`/api/events/${selectedEventId}/stream`, { withCredentials: true });
      activeSource = es;

      es.addEventListener('connected', () => {
        if (disposed || activeSource !== es) return;
        const isReconnect = hasConnectedOnce;
        hasConnectedOnce = true;
        attempt = 0;
        setSseState('connected');
        // SSE is best-effort (non-durable), so always refetch authoritative state after reconnect.
        if (isReconnect) {
          refetchAuthoritativeState();
        }
      });
      es.addEventListener('seat-update', (ev) => {
        if (disposed || activeSource !== es) return;
        try {
          const data = JSON.parse((ev as MessageEvent).data) as {
            seatId: string;
            status: SeatView['status'];
            heldUntil?: string;
          };
          setSeats((prev) =>
            prev.map((s) =>
              s.id === data.seatId
                ? { ...s, status: data.status, heldUntil: data.heldUntil ?? null }
                : s,
            ),
          );
          setLiveFeed((prev) =>
            [
              {
                id: Date.now() + Math.random(),
                seatId: data.seatId,
                status: data.status,
                ts: new Date().toLocaleTimeString('en-IN'),
              },
              ...prev,
            ].slice(0, 8),
          );
          scheduleMetricsRefresh(selectedEventId);
        } catch {
          // ignore malformed SSE frame
        }
      });
      es.addEventListener('queue-update', () => {
        if (disposed || activeSource !== es) return;
        setQueueSignal((n) => n + 1);
      });
      es.addEventListener('event-refresh', () => {
        if (disposed || activeSource !== es) return;
        refetchAuthoritativeState();
        loadEvents();
      });
      es.onerror = () => {
        if (disposed || activeSource !== es) return;
        closeSource();
        scheduleReconnect();
      };
    };

    const onVisibilityChange = () => {
      if (disposed) return;
      if (document.hidden) {
        clearReconnectTimer();
        closeSource();
        setSseState('syncing');
      } else {
        attempt = 0;
        refetchAuthoritativeState();
        connect();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    connect();

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      clearReconnectTimer();
      closeSource();
      setSseState('syncing');
      if (metricsTimerRef.current) {
        clearTimeout(metricsTimerRef.current);
        metricsTimerRef.current = null;
      }
    };
  }, [selectedEventId, view, sseRetryKey, loadEventData, loadEvents, scheduleMetricsRefresh]);

  const handleRefresh = useCallback(() => {
    loadEvents();
    if (selectedEventId) {
      loadEventData(selectedEventId).catch(() => {});
    }
    api.getPlatformOverview().then(setStats).catch(() => {});
    if (sseState === 'offline') {
      setSseRetryKey((n) => n + 1);
    }
  }, [selectedEventId, sseState, loadEvents, loadEventData]);

  function openEventDetail(eventId: string) {
    setLiveFeed([]);
    setSelectedEventId(eventId);
    navigate('event-detail', eventId);
  }

  function openEventBooking(eventId: string) {
    setLiveFeed([]);
    setSelectedEventId(eventId);
    navigate('booking', eventId);
  }

  function promptAuthFor(target?: PendingAuthNav) {
    setPendingAuthNav(target ?? null);
    setAuthOpen(true);
  }

  function handleAuthenticated(authedUser: UserView) {
    setUser(authedUser);
    if (pendingAuthNav) {
      const target = pendingAuthNav;
      setPendingAuthNav(null);
      if (target.eventId) {
        setSelectedEventId(target.eventId);
      }
      navigate(target.view, target.eventId);
    }
  }

  async function signOut() {
    try {
      await api.logout();
    } catch {
      // Clear local session state even if network or Redis logout fails.
    } finally {
      clearLegacyStoredToken();
      setUser(null);
      setMobileMenuOpen(false);
    }
  }

  const selectedEvent = events.find((e) => e.id === selectedEventId) ?? null;

  const initials = user
    ? user.displayName
        .split(' ')
        .map((p) => p[0])
        .join('')
        .slice(0, 2)
        .toUpperCase()
    : 'G';

  return (
    <div className={`site-shell ${isConsoleMode ? 'mode-console' : 'mode-box-office'}`}>
      <a href="#main-content" className="skip-link">
        Skip to content
      </a>
      <header className="topbar">
        <div className="container topbar-inner">
          <div className="topbar-left">
            <button
              className="brand-btn"
              onClick={() => navigate('events')}
              aria-label="Rush home"
            >
              <span className="brand-mark" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                  <path
                    d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 1 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 1 0 0-4V8Z"
                    fill="currentColor"
                  />
                  <line x1="15" y1="6.5" x2="15" y2="17.5" stroke="#120d05" strokeWidth="1.8" strokeDasharray="2 2" />
                </svg>
              </span>
              <span className="brand-name">Rush</span>
              {isConsoleMode && <span className="brand-mode-tag">Console</span>}
            </button>

            <nav className="topnav-links" aria-label="Primary navigation">
              <button
                className={`topnav-link ${view === 'events' || view === 'event-detail' || view === 'booking' ? 'active' : ''}`}
                onClick={() => navigate('events')}
                aria-current={view === 'events' ? 'page' : undefined}
              >
                Events
              </button>
              <button
                className={`topnav-link ${view === 'tickets' ? 'active' : ''}`}
                onClick={() => navigate('tickets')}
                aria-current={view === 'tickets' ? 'page' : undefined}
              >
                My tickets
              </button>
              <button
                className={`topnav-link ${view === 'architecture' ? 'active' : ''}`}
                onClick={() => navigate('architecture')}
                aria-current={view === 'architecture' ? 'page' : undefined}
              >
                How it works
              </button>
            </nav>
          </div>

          <div className="topbar-right">
            {isConsoleMode ? (
              <button className="console-switch in-console" onClick={() => navigate('events')}>
                <ArrowLeft size={15} strokeWidth={1.5} aria-hidden="true" />
                <span>Box office</span>
              </button>
            ) : isAdmin ? (
              <>
                <button className="console-switch" onClick={() => navigate('chaos')}>
                  <Terminal size={15} strokeWidth={1.5} aria-hidden="true" />
                  <span>Console</span>
                </button>
                <span className="topbar-divider" aria-hidden="true" />
              </>
            ) : null}

            <button className="account-btn" onClick={() => promptAuthFor()}>
              <span className="avatar" aria-hidden="true">{initials}</span>
              <span className="account-label">
                {user ? user.displayName.split(' ')[0] : 'Sign in'}
              </span>
            </button>

            {user && (
              <button
                className="btn btn-sm btn-ghost signout-btn"
                onClick={signOut}
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut size={16} strokeWidth={1.5} />
              </button>
            )}

            <button
              type="button"
              className="mobile-menu-trigger"
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-menu-sheet"
              aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
              onClick={() => setMobileMenuOpen((o) => !o)}
            >
              {mobileMenuOpen ? <X size={18} strokeWidth={1.5} /> : <Menu size={18} strokeWidth={1.5} />}
            </button>
          </div>
        </div>
      </header>

      {/* Consumer mobile navigation — hidden during focused booking step to lift seat map above fold */}
      {!isBookingStep && (
        <nav className="mobile-nav-strip" aria-label="Mobile navigation">
          <button
            className={`topnav-link ${view === 'events' || view === 'event-detail' ? 'active' : ''}`}
            aria-current={view === 'events' ? 'page' : undefined}
            onClick={() => navigate('events')}
          >
            Events
          </button>
          <button
            className={`topnav-link ${view === 'tickets' ? 'active' : ''}`}
            aria-current={view === 'tickets' ? 'page' : undefined}
            onClick={() => navigate('tickets')}
          >
            My tickets
          </button>
          <button
            className={`topnav-link ${view === 'architecture' ? 'active' : ''}`}
            aria-current={view === 'architecture' ? 'page' : undefined}
            onClick={() => navigate('architecture')}
          >
            How it works
          </button>
        </nav>
      )}

      {/* Expandable mobile menu sheet separating engineering & account actions */}
      {mobileMenuOpen && (
        <div id="mobile-menu-sheet" className="mobile-menu-sheet" role="region" aria-label="More navigation">
          <div className="mobile-menu-section-label">Explore</div>
          <button className="mobile-menu-item" onClick={() => navigate('events')}>
            Events
          </button>
          <button className="mobile-menu-item" onClick={() => navigate('tickets')}>
            My tickets
          </button>
          <button className="mobile-menu-item" onClick={() => navigate('architecture')}>
            <span className="row" style={{ gap: 8 }}>
              <BookOpen size={16} strokeWidth={1.5} />
              How Rush works
            </span>
          </button>

          {isAdmin && (
            <>
              <div className="mobile-menu-section-label">Admin console</div>
              <button className="mobile-menu-item" onClick={() => navigate('chaos')}>
                <span className="row" style={{ gap: 8 }}>
                  <Zap size={16} strokeWidth={1.5} />
                  Chaos lab
                </span>
              </button>
              <button className="mobile-menu-item" onClick={() => navigate('ops')}>
                <span className="row" style={{ gap: 8 }}>
                  <Activity size={16} strokeWidth={1.5} />
                  Ops &amp; ledger
                </span>
              </button>
              <button className="mobile-menu-item" onClick={() => navigate('organizer')}>
                <span className="row" style={{ gap: 8 }}>
                  <PlusSquare size={16} strokeWidth={1.5} />
                  Organizer studio
                </span>
              </button>
            </>
          )}

          {user && (
            <>
              <div className="mobile-menu-section-label">Account</div>
              <button className="mobile-menu-item" onClick={signOut}>
                <span className="row" style={{ gap: 8 }}>
                  <LogOut size={16} strokeWidth={1.5} />
                  Sign out ({user.displayName.split(' ')[0]})
                </span>
              </button>
            </>
          )}
        </div>
      )}

      {/* Distinct Engineering Console sub-navigation band */}
      {isConsoleMode && (
        <div className="console-banner">
          <div className="container console-banner-inner">
            <nav className="console-tabs" aria-label="Engineering console tabs">
              <button
                className={`console-tab ${view === 'chaos' ? 'active' : ''}`}
                onClick={() => navigate('chaos')}
              >
                <Zap size={15} strokeWidth={1.5} />
                Chaos &amp; concurrency lab
              </button>
              <button
                className={`console-tab ${view === 'ops' ? 'active' : ''}`}
                onClick={() => navigate('ops')}
              >
                <Activity size={15} strokeWidth={1.5} />
                Ops &amp; ledger
              </button>
              <button
                className={`console-tab ${view === 'organizer' ? 'active' : ''}`}
                onClick={() => navigate('organizer')}
              >
                <PlusSquare size={15} strokeWidth={1.5} />
                Organizer studio
              </button>
            </nav>
            <span className="subtle mono">
              {isAdmin ? 'Admin session active' : 'Read-only until admin sign-in'}
            </span>
          </div>
        </div>
      )}

      <main id="main-content" className="site-main" tabIndex={-1}>
        {(eventsError || (view === 'booking' && seatsError)) && (
          <div className="container" style={{ paddingTop: 16 }}>
            <div className="notice bad" style={{ justifyContent: 'space-between', marginBottom: 0, flexWrap: 'wrap' }} role="alert">
              <span>{eventsError || seatsError}</span>
              <button className="btn btn-sm" onClick={handleRefresh}>
                <RefreshCw size={14} strokeWidth={1.5} />
                Retry
              </button>
            </div>
          </div>
        )}

        {(view === 'events' || view === 'event-detail' || view === 'booking') && sseState === 'offline' && !eventsError && (
          <div className="container" style={{ paddingTop: 12 }}>
            <div className="notice warn" style={{ justifyContent: 'space-between', marginBottom: 0, flexWrap: 'wrap' }} role="status" data-testid="sse-offline-banner">
              <span>Live seat updates paused. Counts may be slightly behind.</span>
              <button className="btn btn-sm" onClick={handleRefresh}>
                <RefreshCw size={14} strokeWidth={1.5} />
                Reconnect
              </button>
            </div>
          </div>
        )}

        {view === 'events' && (
          <EventsCatalogView
            events={events}
            loading={eventsLoading}
            onOpenEvent={openEventDetail}
            onOpenArchitecture={() => navigate('architecture')}
          />
        )}

        {view === 'event-detail' && (
          <EventDetailView
            event={selectedEvent}
            loading={eventsLoading}
            seats={seats}
            seatsLoading={seatsLoading}
            holdTtlSeconds={stats?.holdTtlSeconds ?? null}
            enforceAuth={stats?.enforceAuth ?? false}
            admissionEnforced={stats?.admissionEnforced ?? false}
            user={user}
            onBack={() => navigate('events')}
            onBookSeats={openEventBooking}
            onSignInToBook={(eventId) => promptAuthFor({ view: 'booking', eventId })}
            onOpenArchitecture={() => navigate('architecture')}
          />
        )}

        {view === 'booking' && (
          <VenueBookingView
            events={events}
            selectedEventId={selectedEventId}
            seats={seats}
            seatsLoading={seatsLoading}
            metrics={metrics}
            liveFeed={liveFeed}
            sseState={sseState}
            activeUserId={activeUserId}
            user={user}
            holdTtlSeconds={stats?.holdTtlSeconds ?? null}
            chaosEnabled={stats?.chaosEnabled ?? false}
            enforceAuth={stats?.enforceAuth ?? false}
            admissionEnforced={stats?.admissionEnforced ?? false}
            webhookSignatureEnforced={stats?.webhookSignatureEnforced ?? false}
            demoCheckoutEnabled={stats?.demoCheckoutEnabled ?? true}
            queueSignal={queueSignal}
            onOpenAuth={() => promptAuthFor({ view: 'booking', eventId: selectedEventId })}
            onRefresh={handleRefresh}
            onBackToEvent={() =>
              selectedEventId ? navigate('event-detail', selectedEventId) : navigate('events')
            }
            onBackToCatalog={() => navigate('events')}
            onOpenTickets={(reservationId?: string) => {
              setHighlightReservationId(reservationId ?? null);
              setTicketsPollAt(Date.now());
              navigate('tickets');
            }}
            onCheckoutConfirmed={(reservationId: string) => {
              setHighlightReservationId(reservationId);
              setTicketsPollAt(Date.now());
            }}
          />
        )}

        {view === 'tickets' && (
          <div className="container site-main-padded">
            <TicketsView
              events={events}
              activeUserId={activeUserId}
              user={user}
              enforceAuth={stats?.enforceAuth ?? false}
              justConfirmedAt={ticketsPollAt}
              highlightReservationId={highlightReservationId}
              onOpenAuth={() => promptAuthFor({ view: 'tickets' })}
              onGoToEvents={() => navigate('events')}
            />
          </div>
        )}

        {view === 'architecture' && (
          <ArchitectureView
            onBackToEvents={() => navigate('events')}
            onOpenConsole={() => navigate('chaos')}
          />
        )}

        {view === 'chaos' && (
          <div className="container site-main-padded">
            <ChaosLabView
              events={events}
              selectedEventId={selectedEventId}
              onSelectEvent={setSelectedEventId}
              user={user}
              chaosEnabled={stats?.chaosEnabled ?? true}
              onOpenAuth={() => promptAuthFor({ view: 'chaos' })}
              onRefresh={handleRefresh}
            />
          </div>
        )}

        {view === 'ops' && (
          <div className="container site-main-padded">
            <OpsLedgerView
              user={user}
              onOpenAuth={() => promptAuthFor({ view: 'ops' })}
            />
          </div>
        )}

        {view === 'organizer' && (
          <div className="container site-main-padded">
            <OrganizerView
              events={events}
              user={user}
              demoUsersSeeded={stats?.demoUsersSeeded ?? false}
              onOpenAuth={() => promptAuthFor({ view: 'organizer' })}
              onEventsChanged={handleRefresh}
            />
          </div>
        )}
      </main>

      <Footer
        mode={isConsoleMode ? 'console' : 'box-office'}
        isAdmin={isAdmin}
        onNavigate={(v) => navigate(v, v === 'booking' ? selectedEventId : undefined)}
      />

      {authOpen && (
        <AuthModal
          demoUsersSeeded={stats?.demoUsersSeeded ?? false}
          currentUser={user}
          onClose={() => {
            setAuthOpen(false);
            setPendingAuthNav(null);
          }}
          onAuthenticated={handleAuthenticated}
        />
      )}
    </div>
  );
}
