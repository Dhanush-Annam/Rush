import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  MapPin,
  Plus,
  Search,
  Users,
} from 'lucide-react';
import { formatDateShort, formatMoney } from '../api';
import type { EventSummary, PlatformOverview } from '../types';
import { EventArtwork } from './EventArtwork';

interface Props {
  events: EventSummary[];
  stats: PlatformOverview | null;
  loading: boolean;
  onOpenEvent: (eventId: string) => void;
  onOpenChaos: (eventId: string) => void;
  onOpenOrganizer: () => void;
}

const CATEGORIES = ['ALL', 'CONCERT', 'FESTIVAL', 'SPORTS', 'WORKSHOP'];

type SortMode = 'soonest' | 'price_asc' | 'availability';

function statusDotClass(status: string): string {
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
  return status.charAt(0) + status.slice(1).toLowerCase().replace(/_/g, ' ');
}

export function EventsCatalogView({
  events,
  stats,
  loading,
  onOpenEvent,
  onOpenChaos,
  onOpenOrganizer,
}: Props) {
  const [category, setCategory] = useState('ALL');
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortMode>('soonest');

  const featured = useMemo(() => {
    return (
      events.find((e) => e.slug === 'city-lights-live') ??
      events.find((e) => e.status === 'LIVE') ??
      events[0]
    );
  }, [events]);

  const isFiltering = category !== 'ALL' || query.trim().length > 0;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = events.filter((e) => {
      if (!isFiltering && featured && e.id === featured.id) return false;
      if (category !== 'ALL' && e.category !== category) return false;
      if (!q) return true;
      return (
        e.name.toLowerCase().includes(q) ||
        e.venue.toLowerCase().includes(q) ||
        e.organizer.toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'price_asc') return a.minPriceCents - b.minPriceCents;
      if (sortBy === 'availability') return b.availableSeats - a.availableSeats;
      return new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime();
    });
  }, [events, category, query, sortBy, isFiltering, featured]);

  const featuredPct = featured
    ? Math.round((featured.availableSeats / Math.max(1, featured.totalSeats)) * 100)
    : 0;

  return (
    <div>
      {featured && (
        <section className="hero-fullbleed" aria-label="Featured live event">
          <EventArtwork
            slug={featured.slug}
            category={featured.category}
            alt={featured.name}
            className="hero-bg-img"
            eager
          />
          <div className="hero-scrim" aria-hidden="true" />

          <div className="container hero-inner">
            <div className="hero-content">
              <div className="hero-eyebrow">
                <span className={`dot ${statusDotClass(featured.status)}`} />
                <span>{statusLabel(featured.status)} · {featured.category.charAt(0) + featured.category.slice(1).toLowerCase()}</span>
              </div>

              <h1 className="hero-title">{featured.name}</h1>

              <p className="hero-desc">
                {featured.description ||
                  'High-demand seat release backed by PostgreSQL fencing tokens and a FIFO waiting room.'}
              </p>

              <div className="hero-meta">
                <span>
                  <MapPin size={16} strokeWidth={1.5} />
                  {featured.venue}
                </span>
                <span>
                  <Calendar size={16} strokeWidth={1.5} />
                  {formatDateShort(featured.startsAt)}
                </span>
                <span>
                  <Users size={16} strokeWidth={1.5} />
                  Up to {featured.maxSeatsPerUser} {featured.maxSeatsPerUser === 1 ? 'seat' : 'seats'} per account
                </span>
              </div>

              <div className="hero-actions">
                <button className="btn btn-primary btn-lg" onClick={() => onOpenEvent(featured.id)}>
                  Book seats
                  <ArrowRight size={16} strokeWidth={1.5} />
                </button>
                <button className="btn btn-quiet btn-lg" onClick={() => onOpenChaos(featured.id)}>
                  Open Chaos Lab
                </button>
              </div>
            </div>

            <aside className="hero-stat-strip" aria-label="Live inventory">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="subtle">Available seats</span>
                {stats !== null && (
                  <span className={`status-text mono ${stats.oversoldSeats === 0 ? 'ok' : 'bad'}`}>
                    {stats.oversoldSeats} oversold
                  </span>
                )}
              </div>
              <div className="stat-value ok mono">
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
                  paddingTop: 12,
                  borderTop: '1px solid var(--border)',
                  fontSize: 13,
                }}
              >
                <span className="subtle">From</span>
                <span className="mono" style={{ fontWeight: 500 }}>
                  {formatMoney(featured.minPriceCents, featured.currency)}
                </span>
              </div>
            </aside>
          </div>
        </section>
      )}

      <section className="container catalog-body">
        <div className="section-header-row">
          <div>
            <h2 className="section-heading">Upcoming releases</h2>
            <p className="section-sub">
              Live seat counts synced over Server-Sent Events
            </p>
          </div>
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
                {c === 'ALL' ? 'All' : c.charAt(0) + c.slice(1).toLowerCase()}
              </button>
            ))}
          </div>

          <div className="filter-controls">
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortMode)}
              aria-label="Sort events"
            >
              <option value="soonest">Soonest</option>
              <option value="price_asc">Lowest price</option>
              <option value="availability">Most seats</option>
            </select>
            <div style={{ position: 'relative', width: 224, maxWidth: '100%' }}>
              <Search
                size={16}
                strokeWidth={1.5}
                style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-3)' }}
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search"
                aria-label="Search events or venues"
                style={{ width: '100%', paddingLeft: 36 }}
              />
            </div>
          </div>
        </div>

        {loading && events.length === 0 ? (
          <div className="event-grid" aria-busy="true">
            {[1, 2, 3].map((k) => (
              <div className="panel" key={k} style={{ height: 320, opacity: 0.45 }} />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="panel" style={{ textAlign: 'center', padding: '48px 24px' }}>
            <div style={{ fontSize: 16, fontWeight: 500, marginBottom: 8 }}>No matching events</div>
            <p className="muted" style={{ margin: '0 auto 16px', maxWidth: 360 }}>
              No releases matched your current filter or search term.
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
                      <span className="tag">{ev.category.charAt(0) + ev.category.slice(1).toLowerCase()}</span>
                      <span className={`tag ${statusDotClass(ev.status)}`}>
                        <span className={`dot ${statusDotClass(ev.status)}`} />
                        {statusLabel(ev.status)}
                      </span>
                    </div>
                  </div>

                  <div className="event-card-body">
                    <div>
                      <h3>{ev.name}</h3>
                      <div className="subtle" style={{ marginTop: 4 }}>{ev.organizer}</div>
                    </div>

                    <div className="event-card-meta">
                      <span>
                        <MapPin size={16} strokeWidth={1.5} />
                        {ev.venue}
                      </span>
                      <span>
                        <Calendar size={16} strokeWidth={1.5} />
                        {formatDateShort(ev.startsAt)}
                      </span>
                    </div>

                    <div>
                      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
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
                        className="btn btn-sm"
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

            {!isFiltering && filtered.length % 3 === 2 && (
              <article className="host-card" onClick={onOpenOrganizer}>
                <Plus size={18} strokeWidth={1.5} style={{ color: 'var(--text-2)' }} />
                <div>
                  <h3 style={{ margin: '0 0 8px', fontFamily: 'var(--font-display)', fontSize: 18, fontWeight: 500 }}>
                    Publish an event
                  </h3>
                  <p className="muted" style={{ margin: 0, maxWidth: 260 }}>
                    Configure VIP, Gold, and Silver rows with live seating preview in Organizer studio.
                  </p>
                </div>
                <button
                  className="btn btn-sm"
                  style={{ marginTop: 4 }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenOrganizer();
                  }}
                >
                  Open studio
                </button>
              </article>
            )}
          </div>
        )}
      </section>

      {stats && (
        <section className="proof-section" aria-label="Live database metrics">
          <div className="container proof-grid">
            <div>
              <div className="subtle mono">Live from PostgreSQL</div>
              <h2 className="proof-title">Built to stay exact when thousands click at once</h2>
              <p className="page-desc" style={{ marginBottom: 24 }}>
                Every figure on the right is queried directly from PostgreSQL across {stats.totalEvents} events and {stats.simulationRuns} saved simulation {stats.simulationRuns === 1 ? 'run' : 'runs'}.
              </p>
              <button
                className="btn btn-quiet"
                onClick={() => featured && onOpenChaos(featured.id)}
              >
                Inspect Chaos Lab
                <ArrowRight size={16} strokeWidth={1.5} />
              </button>
            </div>

            <div className="proof-stats">
              <div className="proof-stat">
                <div className="proof-num" style={{ color: stats.oversoldSeats === 0 ? 'var(--ok)' : 'var(--bad)' }}>
                  {stats.oversoldSeats}
                </div>
                <div className="proof-lbl">
                  Duplicate confirmed seats across {stats.confirmedReservations} bookings
                </div>
              </div>
              <div className="proof-stat">
                <div className="proof-num">
                  {stats.peakRps !== null ? Math.round(stats.peakRps).toLocaleString() : '—'}
                </div>
                <div className="proof-lbl">
                  {stats.peakRps !== null
                    ? `Peak measured RPS (${stats.simulationRuns} saved ${stats.simulationRuns === 1 ? 'run' : 'runs'})`
                    : 'Peak RPS (run a scenario in Chaos Lab)'}
                </div>
              </div>
              <div className="proof-stat">
                <div className="proof-num">
                  {stats.bestHotSeatP95Ms !== null ? `${stats.bestHotSeatP95Ms.toFixed(1)} ms` : '—'}
                </div>
                <div className="proof-lbl">
                  {stats.bestHotSeatP95Ms !== null
                    ? 'Best hot-seat P95 latency measured'
                    : 'Hot-seat P95 (not yet measured in this DB)'}
                </div>
              </div>
              <div className="proof-stat">
                <div className="proof-num">{stats.ticketsIssued}</div>
                <div className="proof-lbl">
                  Tickets issued · {stats.totalDuplicateReplays} replays · {stats.totalCrashesRecovered} recoveries
                </div>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
