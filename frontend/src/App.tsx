import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  LogOut,
  PlusSquare,
  RefreshCw,
  Terminal,
  Zap,
} from 'lucide-react';
import { ApiError, api, getStoredToken, setStoredToken } from './api';
import { AuthModal } from './components/AuthModal';
import { ChaosLabView } from './components/ChaosLabView';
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

export function App() {
  const initialRoute = parseRoute(window.location.pathname);
  const [view, setView] = useState<AppView>(initialRoute.view);
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [stats, setStats] = useState<PlatformOverview | null>(null);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [selectedEventId, setSelectedEventId] = useState(initialRoute.eventId ?? '');
  const [seats, setSeats] = useState<SeatView[]>([]);
  const [metrics, setMetrics] = useState<EventMetricsSnapshot | null>(null);
  const [liveFeed, setLiveFeed] = useState<{ id: number; seatId: string; status: string; ts: string }[]>([]);
  const [sseConnected, setSseConnected] = useState(false);
  const [user, setUser] = useState<UserView | null>(null);
  const [authOpen, setAuthOpen] = useState(false);

  const metricsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeUserId = user?.email ?? 'guest-demo';
  const isConsoleMode = CONSOLE_VIEWS.has(view);

  const navigate = useCallback((nextView: AppView, eventId?: string, replace = false) => {
    setView(nextView);
    const targetPath = buildPath(nextView, eventId ?? (nextView === 'booking' ? selectedEventId : undefined));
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
      if (route.eventId) {
        setSelectedEventId(route.eventId);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (getStoredToken()) {
      api.me().then(setUser).catch(() => setStoredToken(null));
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
      const msg = err instanceof ApiError ? err.displayMessage : 'Failed to load events';
      setEventsError(msg);
    } finally {
      setEventsLoading(false);
    }
  }, []);

  const loadEventData = useCallback(async (eventId: string) => {
    if (!eventId) return;
    const [seatList, metricSnap] = await Promise.all([
      api.listSeats(eventId),
      api.getMetrics(eventId),
    ]);
    setSeats(seatList);
    setMetrics(metricSnap);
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
    loadEventData(selectedEventId).catch((err) => {
      const msg = err instanceof ApiError ? err.displayMessage : 'Failed to load event inventory';
      setEventsError(msg);
    });

    // Keep SSE stream open only on live box-office views to avoid idle connections in Console mode.
    if (view !== 'events' && view !== 'booking') {
      return;
    }

    const es = new EventSource(`/api/events/${selectedEventId}/stream`);
    es.addEventListener('connected', () => setSseConnected(true));
    es.addEventListener('seat-update', (ev) => {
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
    es.addEventListener('event-refresh', () => {
      loadEventData(selectedEventId).catch(() => {});
      loadEvents();
    });
    es.onerror = () => setSseConnected(false);

    return () => {
      setSseConnected(false);
      if (metricsTimerRef.current) {
        clearTimeout(metricsTimerRef.current);
        metricsTimerRef.current = null;
      }
      es.close();
    };
  }, [selectedEventId, view, loadEventData, loadEvents, scheduleMetricsRefresh]);

  const handleRefresh = useCallback(() => {
    loadEvents();
    if (selectedEventId) {
      loadEventData(selectedEventId).catch(() => {});
    }
  }, [selectedEventId, loadEvents, loadEventData]);

  function openEventBooking(eventId: string) {
    setLiveFeed([]);
    setSelectedEventId(eventId);
    navigate('booking', eventId);
  }

  function openEventChaos(eventId: string) {
    setSelectedEventId(eventId);
    navigate('chaos');
  }

  function signOut() {
    setStoredToken(null);
    setUser(null);
  }

  const initials = user
    ? user.displayName
        .split(' ')
        .map((p) => p[0])
        .join('')
        .slice(0, 2)
        .toUpperCase()
    : 'G';

  return (
    <div className="site-shell">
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
                className={`topnav-link ${view === 'events' ? 'active' : ''}`}
                onClick={() => navigate('events')}
                aria-current={view === 'events' ? 'page' : undefined}
              >
                Events
              </button>
              <button
                className={`topnav-link ${view === 'booking' ? 'active' : ''}`}
                onClick={() => navigate('booking', selectedEventId)}
                aria-current={view === 'booking' ? 'page' : undefined}
              >
                Book seats
              </button>
              <button
                className={`topnav-link ${view === 'tickets' ? 'active' : ''}`}
                onClick={() => navigate('tickets')}
                aria-current={view === 'tickets' ? 'page' : undefined}
              >
                My tickets
              </button>
            </nav>
          </div>

          <div className="topbar-right">
            {(view === 'events' || view === 'booking') && (
              <span className="live-indicator" title="Real-time Server-Sent Events stream">
                <span className={`dot ${sseConnected ? 'ok' : 'warn'}`} />
                {sseConnected ? 'Live' : 'Syncing'}
              </span>
            )}

            {isConsoleMode ? (
              <button className="console-switch" onClick={() => navigate('events')}>
                <ArrowLeft size={16} strokeWidth={1.5} />
                <span className="console-switch-label">Box office</span>
              </button>
            ) : (
              <button className="console-switch" onClick={() => navigate('chaos')}>
                <Terminal size={16} strokeWidth={1.5} />
                <span className="console-switch-label">Console</span>
              </button>
            )}

            <button className="account-btn" onClick={() => setAuthOpen(true)}>
              <span className="avatar">{initials}</span>
              <span className="console-switch-label">
                {user ? user.displayName.split(' ')[0] : 'Sign in'}
              </span>
            </button>

            {user && (
              <button
                className="btn btn-sm btn-ghost"
                onClick={signOut}
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut size={16} strokeWidth={1.5} />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile navigation strip */}
      <nav className="mobile-nav-strip" aria-label="Mobile navigation">
        <button className={`topnav-link ${view === 'events' ? 'active' : ''}`} onClick={() => navigate('events')}>
          Events
        </button>
        <button className={`topnav-link ${view === 'booking' ? 'active' : ''}`} onClick={() => navigate('booking', selectedEventId)}>
          Book seats
        </button>
        <button className={`topnav-link ${view === 'tickets' ? 'active' : ''}`} onClick={() => navigate('tickets')}>
          My tickets
        </button>
        <button className={`topnav-link ${view === 'chaos' ? 'active' : ''}`} onClick={() => navigate('chaos')}>
          Chaos lab
        </button>
        <button className={`topnav-link ${view === 'ops' ? 'active' : ''}`} onClick={() => navigate('ops')}>
          Ops
        </button>
        <button className={`topnav-link ${view === 'organizer' ? 'active' : ''}`} onClick={() => navigate('organizer')}>
          Organizer
        </button>
      </nav>

      {/* Engineering Console sub-navigation band */}
      {isConsoleMode && (
        <div className="console-banner">
          <div className="container console-banner-inner">
            <nav className="console-tabs" aria-label="Engineering console tabs">
              <button
                className={`console-tab ${view === 'chaos' ? 'active' : ''}`}
                onClick={() => navigate('chaos')}
              >
                <Zap size={16} strokeWidth={1.5} />
                Chaos &amp; concurrency lab
              </button>
              <button
                className={`console-tab ${view === 'ops' ? 'active' : ''}`}
                onClick={() => navigate('ops')}
              >
                <Activity size={16} strokeWidth={1.5} />
                Ops &amp; ledger
              </button>
              <button
                className={`console-tab ${view === 'organizer' ? 'active' : ''}`}
                onClick={() => navigate('organizer')}
              >
                <PlusSquare size={16} strokeWidth={1.5} />
                Organizer studio
              </button>
            </nav>
            <span className="subtle mono">
              {user?.role === 'ADMIN' ? 'Admin session active' : 'Read-only until admin sign-in'}
            </span>
          </div>
        </div>
      )}

      <main className="site-main">
        {eventsError && (
          <div className="container" style={{ paddingTop: 20 }}>
            <div className="notice bad" style={{ justifyContent: 'space-between', marginBottom: 0 }} role="alert">
              <span>{eventsError}</span>
              <button className="btn btn-sm" onClick={handleRefresh}>
                <RefreshCw size={14} strokeWidth={1.5} />
                Retry
              </button>
            </div>
          </div>
        )}

        {view === 'events' && (
          <EventsCatalogView
            events={events}
            stats={stats}
            loading={eventsLoading}
            onOpenEvent={openEventBooking}
            onOpenChaos={openEventChaos}
            onOpenOrganizer={() => navigate('organizer')}
          />
        )}

        {view === 'booking' && (
          <VenueBookingView
            events={events}
            selectedEventId={selectedEventId}
            onSelectEvent={(id) => {
              setLiveFeed([]);
              setSelectedEventId(id);
              navigate('booking', id, true);
            }}
            seats={seats}
            metrics={metrics}
            liveFeed={liveFeed}
            activeUserId={activeUserId}
            user={user}
            holdTtlSeconds={stats?.holdTtlSeconds ?? null}
            chaosEnabled={stats?.chaosEnabled ?? true}
            onOpenAuth={() => setAuthOpen(true)}
            onRefresh={handleRefresh}
            onBackToCatalog={() => navigate('events')}
            onOpenTickets={() => navigate('tickets')}
          />
        )}

        {view === 'tickets' && (
          <div className="container site-main-padded">
            <TicketsView
              activeUserId={activeUserId}
              onOpenAuth={() => setAuthOpen(true)}
              onGoToEvents={() => navigate('events')}
            />
          </div>
        )}

        {view === 'chaos' && (
          <div className="container site-main-padded">
            <ChaosLabView
              events={events}
              selectedEventId={selectedEventId}
              onSelectEvent={setSelectedEventId}
              user={user}
              chaosEnabled={stats?.chaosEnabled ?? true}
              onOpenAuth={() => setAuthOpen(true)}
              onRefresh={handleRefresh}
            />
          </div>
        )}

        {view === 'ops' && (
          <div className="container site-main-padded">
            <OpsLedgerView
              user={user}
              onOpenAuth={() => setAuthOpen(true)}
            />
          </div>
        )}

        {view === 'organizer' && (
          <div className="container site-main-padded">
            <OrganizerView
              events={events}
              user={user}
              demoUsersSeeded={stats?.demoUsersSeeded ?? false}
              onOpenAuth={() => setAuthOpen(true)}
              onEventsChanged={handleRefresh}
            />
          </div>
        )}
      </main>

      <Footer
        stats={stats}
        onNavigate={(v) => navigate(v, v === 'booking' ? selectedEventId : undefined)}
      />

      {authOpen && (
        <AuthModal
          demoUsersSeeded={stats?.demoUsersSeeded ?? false}
          onClose={() => setAuthOpen(false)}
          onAuthenticated={setUser}
        />
      )}
    </div>
  );
}
