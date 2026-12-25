import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Armchair,
  Calendar,
  LogOut,
  PlusSquare,
  RefreshCw,
  Ticket,
  Zap,
} from 'lucide-react';
import { ApiError, api, getStoredToken, setStoredToken } from './api';
import { AuthModal } from './components/AuthModal';
import { ChaosLabView } from './components/ChaosLabView';
import { EventsCatalogView } from './components/EventsCatalogView';
import { OpsLedgerView } from './components/OpsLedgerView';
import { OrganizerView } from './components/OrganizerView';
import { TicketsView } from './components/TicketsView';
import { VenueBookingView } from './components/VenueBookingView';
import { buildPath, parseRoute } from './router';
import type {
  AppView,
  EventMetricsSnapshot,
  EventSummary,
  SeatView,
  UserView,
} from './types';

export function App() {
  const initialRoute = parseRoute(window.location.pathname);
  const [view, setView] = useState<AppView>(initialRoute.view);
  const [events, setEvents] = useState<EventSummary[]>([]);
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
      const list = await api.listEvents();
      setEvents(list);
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

  // Throttle metrics HTTP refreshes triggered by SSE bursts so high-concurrency waves never self-DDoS the backend.
  const scheduleMetricsRefresh = useCallback((eventId: string) => {
    if (metricsTimerRef.current) return;
    metricsTimerRef.current = setTimeout(() => {
      metricsTimerRef.current = null;
      api.getMetrics(eventId).then(setMetrics).catch(() => {});
    }, 350);
  }, []);

  useEffect(() => {
    if (!selectedEventId) return;
    loadEventData(selectedEventId).catch((err) => {
      const msg = err instanceof ApiError ? err.displayMessage : 'Failed to load event inventory';
      setEventsError(msg);
    });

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
  }, [selectedEventId, loadEventData, loadEvents, scheduleMetricsRefresh]);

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
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
              <path
                d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 1 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 1 0 0-4V8Z"
                fill="currentColor"
              />
              <line x1="15" y1="6.5" x2="15" y2="17.5" stroke="#101217" strokeWidth="1.6" strokeDasharray="2 2" />
            </svg>
          </div>
          <div>
            <div className="brand-name">Rush</div>
            <div className="brand-sub">Live box office</div>
          </div>
        </div>

        <nav className="nav-section" aria-label="Box office navigation">
          <div className="nav-label">Box office</div>
          <button
            className={`nav-item ${view === 'events' ? 'active' : ''}`}
            onClick={() => navigate('events')}
            aria-current={view === 'events' ? 'page' : undefined}
          >
            <Calendar size={16} strokeWidth={1.5} />
            Events
            <span className="nav-badge">{events.length}</span>
          </button>
          <button
            className={`nav-item ${view === 'booking' ? 'active' : ''}`}
            onClick={() => navigate('booking', selectedEventId)}
            aria-current={view === 'booking' ? 'page' : undefined}
          >
            <Armchair size={16} strokeWidth={1.5} />
            Book seats
          </button>
          <button
            className={`nav-item ${view === 'tickets' ? 'active' : ''}`}
            onClick={() => navigate('tickets')}
            aria-current={view === 'tickets' ? 'page' : undefined}
          >
            <Ticket size={16} strokeWidth={1.5} />
            My tickets
          </button>
        </nav>

        <nav className="nav-section" aria-label="Engineering navigation">
          <div className="nav-label">Engineering</div>
          <button
            className={`nav-item ${view === 'chaos' ? 'active' : ''}`}
            onClick={() => navigate('chaos')}
            aria-current={view === 'chaos' ? 'page' : undefined}
          >
            <Zap size={16} strokeWidth={1.5} />
            Chaos lab
          </button>
          <button
            className={`nav-item ${view === 'ops' ? 'active' : ''}`}
            onClick={() => navigate('ops')}
            aria-current={view === 'ops' ? 'page' : undefined}
          >
            <Activity size={16} strokeWidth={1.5} />
            Ops &amp; ledger
          </button>
          <button
            className={`nav-item ${view === 'organizer' ? 'active' : ''}`}
            onClick={() => navigate('organizer')}
            aria-current={view === 'organizer' ? 'page' : undefined}
          >
            <PlusSquare size={16} strokeWidth={1.5} />
            Organizer
          </button>
        </nav>

        <div className="sidebar-footer">
          <div className="sse-row">
            <span className={`dot ${sseConnected ? 'ok' : 'warn'}`} />
            SSE {sseConnected ? 'live' : 'reconnecting'}
          </div>

          <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
            <button className="user-pill" onClick={() => setAuthOpen(true)}>
              <span className="avatar">{initials}</span>
              <span className="user-meta">
                <div className="user-name">{user ? user.displayName : 'Sign in'}</div>
                <div className="user-role">{user ? user.role : 'Guest session'}</div>
              </span>
            </button>
            {user && (
              <button
                className="btn btn-sm"
                style={{ height: 46, padding: '0 9px' }}
                onClick={signOut}
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut size={14} strokeWidth={1.6} />
              </button>
            )}
          </div>
        </div>
      </aside>

      <main className="main">
        {eventsError && (
          <div className="notice bad" style={{ justifyContent: 'space-between' }} role="alert">
            <span>{eventsError}</span>
            <button className="btn btn-sm" onClick={handleRefresh}>
              <RefreshCw size={12} strokeWidth={1.6} />
              Retry
            </button>
          </div>
        )}

        {view === 'events' && (
          <EventsCatalogView
            events={events}
            loading={eventsLoading}
            onOpenEvent={openEventBooking}
            onOpenChaos={openEventChaos}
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
            onOpenAuth={() => setAuthOpen(true)}
            onRefresh={handleRefresh}
            onBackToCatalog={() => navigate('events')}
            onOpenTickets={() => navigate('tickets')}
          />
        )}
        {view === 'tickets' && (
          <TicketsView
            activeUserId={activeUserId}
            onOpenAuth={() => setAuthOpen(true)}
            onGoToEvents={() => navigate('events')}
          />
        )}
        {view === 'chaos' && (
          <ChaosLabView
            events={events}
            selectedEventId={selectedEventId}
            onSelectEvent={setSelectedEventId}
            user={user}
            onOpenAuth={() => setAuthOpen(true)}
            onRefresh={handleRefresh}
          />
        )}
        {view === 'ops' && (
          <OpsLedgerView
            user={user}
            onOpenAuth={() => setAuthOpen(true)}
          />
        )}
        {view === 'organizer' && (
          <OrganizerView
            events={events}
            user={user}
            onOpenAuth={() => setAuthOpen(true)}
            onEventsChanged={handleRefresh}
          />
        )}
      </main>

      {authOpen && (
        <AuthModal onClose={() => setAuthOpen(false)} onAuthenticated={setUser} />
      )}
    </div>
  );
}
