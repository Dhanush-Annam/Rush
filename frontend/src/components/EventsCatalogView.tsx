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
  if (status === 'LIVE') return 'On sale';
  if (status === 'SCHEDULED') return 'Upcoming';
  if (status === 'SOLD_OUT') return 'Sold out';
  if (status === 'ENDED') return 'Ended';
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

  const featuredPct = featured
    ? Math.round((featured.availableSeats / Math.max(1, featured.totalSeats)) * 100)
    : 0;

  return (
    <div>
      {loading && events.length === 0 && (
        <div className="panel" style={{ height: 340, opacity: 0.45, marginBottom: 24 }} aria-busy="true" />
      )}

      {featured && (
        <section className="hero-banner" aria-label="Featured event">
          <EventArtwork
            slug={featured.slug}
            category={featured.category}
            alt={featured.name}
            className="hero-bg-img"
            eager
          />
          <div className="hero-scrim" aria-hidden="true" />

          <div className="hero-content">
            <div className="row">
              <span className="pill accent">Featured drop</span>
              <span className="pill glass">
                <span className={`dot ${featured.status === 'LIVE' ? 'ok' : featured.status === 'SCHEDULED' ? 'warn' : 'bad'}`} />
                {statusLabel(featured.status)}
              </span>
            </div>

            <h1 className="hero-title">{featured.name}</h1>

            <p className="hero-desc">
              {featured.description ||
                'High-demand release protected by PostgreSQL fencing tokens and a FIFO waiting room.'}
            </p>

            <div className="hero-meta">
              <span>
                <MapPin size={15} strokeWidth={1.6} />
                {featured.venue}
              </span>
              <span>
                <Calendar size={15} strokeWidth={1.6} />
                {formatDateShort(featured.startsAt)}
              </span>
              <span>
                <Users size={15} strokeWidth={1.6} />
                Max {featured.maxSeatsPerUser} {featured.maxSeatsPerUser === 1 ? 'seat' : 'seats'} per person
              </span>
            </div>

            <div className="hero-actions">
              <button className="btn btn-primary" onClick={() => onOpenEvent(featured.id)}>
                Book seats
                <ArrowRight size={15} strokeWidth={1.8} />
              </button>
              <button className="btn btn-glass" onClick={() => onOpenChaos(featured.id)}>
                Stress test this drop
              </button>
            </div>
          </div>

          <aside className="hero-inventory-card" aria-label="Live inventory">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="subtle">Available seats</span>
              <span className="pill glass" style={{ height: 20, fontSize: 10 }}>
                <ShieldCheck size={11} strokeWidth={1.7} />
                0 oversells
              </span>
            </div>
            <div className="kpi-value ok mono" style={{ fontSize: 28 }}>
              {featured.availableSeats}
              <span style={{ fontSize: 14, color: 'var(--text-3)' }}> / {featured.totalSeats}</span>
            </div>
            <div className="progress-track">
              <div
                className={`progress-fill ${featuredPct < 20 ? 'bad' : featuredPct < 50 ? 'warn' : ''}`}
                style={{ width: `${featuredPct}%` }}
              />
            </div>
            <div
              className="row"
              style={{
                justifyContent: 'space-between',
                paddingTop: 10,
                borderTop: '1px solid rgba(255,255,255,0.1)',
                fontSize: 12,
              }}
            >
              <span className="subtle">Starting from</span>
              <span className="mono" style={{ fontWeight: 500 }}>
                {formatMoney(featured.minPriceCents, featured.currency)}
              </span>
            </div>
          </aside>
        </section>
      )}

      <div className="catalog-section-head">
        <h2 className="catalog-section-title">Upcoming releases</h2>
        <span className="subtle mono">{filtered.length} showing</span>
      </div>

      <div className="filter-bar">
        <div className="filter-pills">
          {CATEGORIES.map((c) => (
            <button
              key={c}
              className={`filter-pill ${category === c ? 'active' : ''}`}
              onClick={() => setCategory(c)}
            >
              {c === 'ALL' ? 'All events' : c.charAt(0) + c.slice(1).toLowerCase()}
            </button>
          ))}
        </div>

        <div style={{ position: 'relative', width: 256, maxWidth: '100%' }}>
          <Search
            size={14}
            strokeWidth={1.6}
            style={{ position: 'absolute', left: 11, top: 11, color: 'var(--text-3)' }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search events or venues"
            aria-label="Search events or venues"
            style={{ width: '100%', paddingLeft: 34 }}
          />
        </div>
      </div>

      {!loading && filtered.length === 0 ? (
        <div className="panel" style={{ textAlign: 'center', padding: '48px 24px' }}>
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
              <article
                className="event-card"
                key={ev.id}
                onClick={() => onOpenEvent(ev.id)}
              >
                <div className="event-poster">
                  <EventArtwork
                    slug={ev.slug}
                    category={ev.category}
                    alt={ev.name}
                    className="event-poster-img"
                  />
                  <div className="event-poster-scrim" aria-hidden="true" />
                  <div className="event-poster-badges">
                    <span className="pill glass">{ev.category.charAt(0) + ev.category.slice(1).toLowerCase()}</span>
                    <span className={`pill ${statusPillClass(ev.status)}`}>
                      <span className={`dot ${ev.status === 'LIVE' ? 'ok' : ev.status === 'SCHEDULED' ? 'warn' : 'bad'}`} />
                      {statusLabel(ev.status)}
                    </span>
                  </div>
                </div>

                <div className="event-card-body">
                  <div>
                    <h3>{ev.name}</h3>
                    <div className="subtle" style={{ marginTop: 3 }}>{ev.organizer}</div>
                  </div>

                  <div className="event-card-meta">
                    <span>
                      <MapPin size={13} strokeWidth={1.6} />
                      {ev.venue}
                    </span>
                    <span>
                      <Calendar size={13} strokeWidth={1.6} />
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
                      <div className="mono" style={{ fontSize: 15, fontWeight: 500 }}>
                        {formatMoney(ev.minPriceCents, ev.currency)}
                      </div>
                    </div>
                    <button
                      className={`btn btn-sm ${soldOut ? '' : 'btn-primary'}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenEvent(ev.id);
                      }}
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
