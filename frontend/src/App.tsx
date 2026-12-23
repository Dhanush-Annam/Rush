import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { BookingView } from './components/BookingView';
import { ChaosLabView } from './components/ChaosLabView';
import type { EventMetricsSnapshot, EventSummary, SeatView } from './types';

type Tab = 'booking' | 'chaos';

export function App() {
  const [tab, setTab] = useState<Tab>('chaos');
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string>('');
  const [seats, setSeats] = useState<SeatView[]>([]);
  const [metrics, setMetrics] = useState<EventMetricsSnapshot | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  const loadEvents = useCallback(async () => {
    const list = await api.listEvents();
    setEvents(list);
    setSelectedEventId((prev) => prev || list[0]?.id || '');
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

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">R</div>
          <div>
            <h1>Rush</h1>
            <p>High-Concurrency Ticket Reservation &amp; Chaos Verification Platform</p>
          </div>
        </div>

        <nav className="tabs">
          <button
            className={`tab-btn ${tab === 'chaos' ? 'active' : ''}`}
            onClick={() => setTab('chaos')}
          >
            Engineering Chaos Lab
          </button>
          <button
            className={`tab-btn ${tab === 'booking' ? 'active' : ''}`}
            onClick={() => setTab('booking')}
          >
            Live Booking
          </button>
        </nav>

        <span className={`live-pill ${sseConnected ? 'connected' : ''}`}>
          <span className="live-dot" />
          SSE {sseConnected ? 'LIVE' : 'CONNECTING'}
        </span>
      </header>

      {tab === 'chaos' ? (
        <ChaosLabView
          events={events}
          selectedEventId={selectedEventId}
          onSelectEvent={setSelectedEventId}
          onRefresh={handleRefresh}
        />
      ) : (
        <BookingView
          events={events}
          selectedEventId={selectedEventId}
          onSelectEvent={setSelectedEventId}
          seats={seats}
          metrics={metrics}
          onRefresh={handleRefresh}
        />
      )}
    </div>
  );
}
