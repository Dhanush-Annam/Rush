import { useMemo, useState } from 'react';
import { ArrowRight, Calendar, MapPin, Search, ShieldCheck, Users } from 'lucide-react';
import { formatDateShort, formatMoney } from '../api';
import type { EventSummary } from '../types';
import { EventArtwork } from './EventArtwork';

interface Props {
  events: EventSummary[];
  loading: boolean;
  onOpenEvent: (eventId: string) => void;
  onOpenChaos: (eventId: string) => void;
}

const CATEGORIES = ['ALL', 'CONCERT', 'FESTIVAL', 'SPORTS', 'WORKSHOP'];

function statusPillClass(status: string): string {
  if (status === 'LIVE') return 'ok';
  if (status === 'SCHEDULED') return 'warn';
  if (status === 'SOLD_OUT') return 'bad';
  return '';
}

function statusLabel(status: string): string {
  return status.replace('_', ' ');
}

export function EventsCatalogView({ events, loading, onOpenEvent, onOpenChaos }: Props) {
  const [category, setCategory] = useState('ALL');
  const [query, setQuery] = useState('');

  const featured = useMemo(() => {
    return (
      events.find((e) => e.slug === 'city-lights-live') ??
      events.find((e) => e.status === 'LIVE') ??
      events[0]
    );
  }, [events]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((e) => {
      if (category !== 'ALL' && e.category !== category) return false;
      if (!q) return true;
      return (
        e.name.toLowerCase().includes(q) ||
        e.venue.toLowerCase().includes(q) ||
        e.organizer.toLowerCase().includes(q)
      );
    });
  }, [events, category, query]);

  const totalSeats = events.reduce((acc, e) => acc + e.totalSeats, 0);
  const totalAvailable = events.reduce((acc, e) => acc + e.availableSeats, 0);
  const liveCount = events.filter((e) => e.status === 'LIVE').length;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Live events &amp; drops</h1>
          <p className="page-desc">
            Select an event to join the waiting room, hold seats with fencing tokens, or run contention drills
          </p>
        </div>
        <div className="header-actions">
          <span className="pill ok">
            <span className="dot ok" />
            {liveCount} live now
          </span>
          <span className="pill mono">
            {totalAvailable}/{totalSeats} seats open
          </span>
        </div>
      </div>

      {loading && events.length === 0 && (
        <div className="event-grid" aria-busy="true" aria-label="Loading events">
          {[1, 2, 3].map((k) => (
            <div className="panel" key={k} style={{ height: 260, opacity: 0.55 }} />
          ))}
        </div>
      )}

      {featured && (
        <section className="spotlight">
          <div className="spotlight-body">
            <div className="row">
              <span className="pill accent">Featured drop</span>
              <span className="pill">{featured.category}</span>
              <span className={`pill ${statusPillClass(featured.status)}`}>
                {statusLabel(featured.status)}
              </span>
            </div>
            <h2 className="spotlight-title">{featured.name}</h2>
            <p className="spotlight-desc">
              {featured.description ||
                'Limited-release ticket drop with PostgreSQL fencing and Redis admission control.'}
            </p>
            <div className="spotlight-meta">
              <span>
                <MapPin size={14} strokeWidth={1.5} />
                {featured.venue}
              </span>
              <span>
                <Calendar size={14} strokeWidth={1.5} />
                {formatDateShort(featured.startsAt)}
              </span>
              <span>
                <Users size={14} strokeWidth={1.5} />
                Max {featured.maxSeatsPerUser} {featured.maxSeatsPerUser === 1 ? 'seat' : 'seats'}/user
              </span>
            </div>
            <div className="row">
              <button className="btn btn-primary" onClick={() => onOpenEvent(featured.id)}>
                Book seats
                <ArrowRight size={15} strokeWidth={1.75} />
              </button>
              <button className="btn" onClick={() => onOpenChaos(featured.id)}>
                Run stress test
              </button>
            </div>
          </div>

          <div className="spotlight-stats">
            <EventArtwork category={featured.category} compact />
            <div>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
                <span className="subtle">Available inventory</span>
                <span className="pill">
                  <ShieldCheck size={11} strokeWidth={1.6} />
                  0-oversell lock
                </span>
              </div>
              <div className="kpi-value ok mono">
                {featured.availableSeats}
                <span className="muted" style={{ fontSize: 13 }}> / {featured.totalSeats}</span>
              </div>
              <div className="progress-track" style={{ marginTop: 8 }}>
                <div
                  className={`progress-fill ${
                    featured.availableSeats / Math.max(1, featured.totalSeats) < 0.2
                      ? 'bad'
                      : featured.availableSeats / Math.max(1, featured.totalSeats) < 0.5
                      ? 'warn'
                      : ''
                  }`}
                  style={{
                    width: `${Math.round((featured.availableSeats / Math.max(1, featured.totalSeats)) * 100)}%`,
                  }}
                />
              </div>
            </div>
            <div className="row" style={{ justifyContent: 'space-between', paddingTop: 10, borderTop: '1px solid var(--border)' }}>
              <span className="subtle">Price band</span>
              <span className="mono" style={{ fontSize: 13, fontWeight: 500 }}>
                {formatMoney(featured.minPriceCents, featured.currency)}
                {featured.maxPriceCents !== featured.minPriceCents
                  ? ` – ${formatMoney(featured.maxPriceCents, featured.currency)}`
                  : ''}
              </span>
            </div>
          </div>
        </section>
      )}

      <div className="filter-bar">
        <div className="filter-pills">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              className={`filter-pill ${category === c ? 'active' : ''}`}
              onClick={() => setCategory(c)}
            >
              {c === 'ALL' ? 'All' : c.charAt(0) + c.slice(1).toLowerCase()}
            </button>
          ))}
        </div>

        <div style={{ position: 'relative', width: 260, maxWidth: '100%' }}>
          <Search
            size={14}
            strokeWidth={1.5}
            style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-3)' }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search events or venues"
            aria-label="Search events or venues"
            style={{ width: '100%', paddingLeft: 32 }}
          />
        </div>
      </div>

      {!loading && filtered.length === 0 ? (
        <div className="panel" style={{ textAlign: 'center', padding: '44px 24px' }}>
          <Search size={24} strokeWidth={1.5} style={{ color: 'var(--text-3)', marginBottom: 10 }} />
          <div style={{ fontSize: 15, fontWeight: 500, marginBottom: 6 }}>No matching events</div>
          <p className="muted" style={{ margin: '0 auto 16px', maxWidth: 360 }}>
            No events matched your current filter or search term.
          </p>
          <button
            className="btn btn-sm"
            onClick={() => {
              setCategory('ALL');
              setQuery('');
            }}
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="event-grid">
          {filtered.map((ev) => {
            const pct = Math.round((ev.availableSeats / Math.max(1, ev.totalSeats)) * 100);
            const soldOut = ev.status === 'SOLD_OUT';
            return (
              <article className="event-card" key={ev.id}>
                <EventArtwork category={ev.category} compact />
                <div className="event-card-body">
                  <div className="event-card-top">
                    <span className="pill">{ev.category}</span>
                    <span className={`pill ${statusPillClass(ev.status)}`}>
                      {statusLabel(ev.status)}
                    </span>
                  </div>

                  <div>
                    <h3>{ev.name}</h3>
                    <div className="subtle" style={{ marginTop: 2 }}>{ev.organizer}</div>
                  </div>

                  <div className="event-card-meta">
                    <span>
                      <MapPin size={13} strokeWidth={1.5} />
                      {ev.venue}
                    </span>
                    <span>
                      <Calendar size={13} strokeWidth={1.5} />
                      {formatDateShort(ev.startsAt)}
                    </span>
                  </div>

                  <div>
                    <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                      <span className="subtle">Remaining seats</span>
                      <span className="mono" style={{ fontSize: 12 }}>
                        {ev.availableSeats} / {ev.totalSeats}
                      </span>
                    </div>
                    <div className="progress-track">
                      <div
                        className={`progress-fill ${pct < 20 ? 'bad' : pct < 50 ? 'warn' : ''}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>

                  <div className="event-card-foot">
                    <div>
                      <div className="subtle">From</div>
                      <div className="mono" style={{ fontSize: 14, fontWeight: 500 }}>
                        {formatMoney(ev.minPriceCents, ev.currency)}
                      </div>
                    </div>
                    <button
                      className={`btn btn-sm ${soldOut ? '' : 'btn-primary'}`}
                      onClick={() => onOpenEvent(ev.id)}
                    >
                      {soldOut ? 'View chart' : 'Select seats'}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
