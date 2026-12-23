import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Armchair,
  Calendar,
  LogOut,
  PlusSquare,
  Ticket,
  Zap,
} from 'lucide-react';
import { api, getStoredToken, setStoredToken } from './api';
import { AuthModal } from './components/AuthModal';
import { ChaosLabView } from './components/ChaosLabView';
import { EventsCatalogView } from './components/EventsCatalogView';
import { OpsLedgerView } from './components/OpsLedgerView';
import { OrganizerView } from './components/OrganizerView';
import { TicketsView } from './components/TicketsView';
import { VenueBookingView } from './components/VenueBookingView';
import type {
  AppView,
  EventMetricsSnapshot,
  EventSummary,
  SeatView,
  UserView,
} from './types';

export function App() {
  const [view, setView] = useState<AppView>('events');
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [selectedEventId, setSelectedEventId] = useState('');
  const [seats, setSeats] = useState<SeatView[]>([]);
  const [metrics, setMetrics] = useState<EventMetricsSnapshot | null>(null);
  const [liveFeed, setLiveFeed] = useState<{ id: number; seatId: string; status: string; ts: string }[]>([]);
  const [sseConnected, setSseConnected] = useState(false);
  const [user, setUser] = useState<UserView | null>(null);
  const [authOpen, setAuthOpen] = useState(false);

  const activeUserId = user?.email ?? 'guest-demo';

  useEffect(() => {
    if (getStoredToken()) {
      api.me().then(setUser).catch(() => setStoredToken(null));
    }
  }, []);

  const loadEvents = useCallback(async () => {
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
    loadEvents().catch(() => {});
  }, [loadEvents]);

  useEffect(() => {
    if (!selectedEventId) return;
    loadEventData(selectedEventId).catch(() => {});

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
          [{ id: Date.now() + Math.random(), seatId: data.seatId, status: data.status, ts: new Date().toLocaleTimeString('en-IN') }, ...prev].slice(0, 8),
        );
        api.getMetrics(selectedEventId).then(setMetrics).catch(() => {});
      } catch {
        // ignore malformed event
      }
    });
    es.addEventListener('event-refresh', () => {
      loadEventData(selectedEventId).catch(() => {});
      loadEvents().catch(() => {});
    });
    es.onerror = () => setSseConnected(false);

    return () => {
      setSseConnected(false);
      es.close();
    };
  }, [selectedEventId, loadEventData, loadEvents]);

  const handleRefresh = useCallback(() => {
    loadEvents().catch(() => {});
    if (selectedEventId) {
      loadEventData(selectedEventId).catch(() => {});
    }
  }, [selectedEventId, loadEvents, loadEventData]);

  function openEventBooking(eventId: string) {
    setSelectedEventId(eventId);
    setView('booking');
  }

  function openEventChaos(eventId: string) {
    setSelectedEventId(eventId);
    setView('chaos');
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
          <div className="brand-mark">R</div>
          <div>
            <div className="brand-name">Rush</div>
            <div className="brand-sub">Ticketing Engine</div>
          </div>
        </div>

        <nav className="nav-section">
          <div className="nav-label">Box office</div>
          <button
            className={`nav-item ${view === 'events' ? 'active' : ''}`}
            onClick={() => setView('events')}
          >
            <Calendar size={16} strokeWidth={1.5} />
            Events
            <span className="nav-badge">{events.length}</span>
          </button>
          <button
            className={`nav-item ${view === 'booking' ? 'active' : ''}`}
            onClick={() => setView('booking')}
          >
            <Armchair size={16} strokeWidth={1.5} />
            Book seats
          </button>
          <button
            className={`nav-item ${view === 'tickets' ? 'active' : ''}`}
            onClick={() => setView('tickets')}
          >
            <Ticket size={16} strokeWidth={1.5} />
            My tickets
          </button>
        </nav>

        <nav className="nav-section">
          <div className="nav-label">Engineering</div>
          <button
            className={`nav-item ${view === 'chaos' ? 'active' : ''}`}
            onClick={() => setView('chaos')}
          >
            <Zap size={16} strokeWidth={1.5} />
            Chaos lab
          </button>
          <button
            className={`nav-item ${view === 'ops' ? 'active' : ''}`}
            onClick={() => setView('ops')}
          >
            <Activity size={16} strokeWidth={1.5} />
            Ops &amp; ledger
          </button>
          <button
            className={`nav-item ${view === 'organizer' ? 'active' : ''}`}
            onClick={() => setView('organizer')}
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
              >
                <LogOut size={14} strokeWidth={1.6} />
              </button>
            )}
          </div>
        </div>
      </aside>

      <main className="main">
        {view === 'events' && (
          <EventsCatalogView
            events={events}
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
            }}
            seats={seats}
            metrics={metrics}
            liveFeed={liveFeed}
            activeUserId={activeUserId}
            onRefresh={handleRefresh}
            onBackToCatalog={() => setView('events')}
            onOpenTickets={() => setView('tickets')}
          />
        )}
        {view === 'tickets' && (
          <TicketsView
            activeUserId={activeUserId}
            onGoToEvents={() => setView('events')}
          />
        )}
        {view === 'chaos' && (
          <ChaosLabView
            events={events}
            selectedEventId={selectedEventId}
            onSelectEvent={setSelectedEventId}
            onRefresh={handleRefresh}
          />
        )}
        {view === 'ops' && <OpsLedgerView />}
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
