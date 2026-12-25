import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  MapPin,
  Plus,
  Search,
  ShieldCheck,
  Terminal,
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
      // Avoid repeating the hero event inside the default unfiltered catalog grid.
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
      {/* Full-bleed atmospheric hero */}
      {featured && (
        <section className="hero-fullbleed" aria-label="Featured live drop">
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
                  'Limited-release drop backed by PostgreSQL fencing tokens and a FIFO waiting room.'}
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
                  Up to {featured.maxSeatsPerUser} {featured.maxSeatsPerUser === 1 ? 'seat' : 'seats'} per account
                </span>
              </div>

              <div className="hero-actions">
                <button className="btn btn-primary btn-lg" onClick={() => onOpenEvent(featured.id)}>
                  Book seats
                  <ArrowRight size={16} strokeWidth={1.9} />
                </button>
                <button className="btn btn-glass btn-lg" onClick={() => onOpenChaos(featured.id)}>
                  <Terminal size={15} strokeWidth={1.7} />
                  Stress test drop
                </button>
              </div>
            </div>

            <aside className="hero-stat-strip" aria-label="Live availability">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="subtle">Live inventory</span>
                {stats !== null && (
                  <span
                    className={`pill ${stats.oversoldSeats === 0 ? 'ok' : 'bad'}`}
                    style={{ height: 20, fontSize: 10 }}
                  >
                    <ShieldCheck size={11} strokeWidth={1.7} />
                    {stats.oversoldSeats} oversold
                  </span>
                )}
              </div>
              <div className="stat-value ok mono" style={{ fontSize: 32 }}>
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
                  fontSize: 12.5,
                }}
              >
                <span className="subtle">Tickets from</span>
                <span className="mono" style={{ fontWeight: 500 }}>
                  {formatMoney(featured.minPriceCents, featured.currency)}
                </span>
              </div>
            </aside>
          </div>
        </section>
      )}

      {/* Main Catalog */}
      <section className="container catalog-body">
        <div className="section-header-row">
          <div>
            <h2 className="section-heading">Upcoming releases</h2>
            <p className="section-sub">
              Real-time seat availability synced over Server-Sent Events
            </p>
          </div>
          <span className="subtle mono">{filtered.length} events</span>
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
              <option value="soonest">Sort: Soonest</option>
              <option value="price_asc">Sort: Lowest price</option>
              <option value="availability">Sort: Most seats</option>
            </select>
            <div style={{ position: 'relative', width: 236, maxWidth: '100%' }}>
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
        </div>

        {loading && events.length === 0 ? (
          <div className="event-grid" aria-busy="true">
            {[1, 2, 3].map((k) => (
              <div className="panel" key={k} style={{ height: 320, opacity: 0.45 }} />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="panel" style={{ textAlign: 'center', padding: '52px 24px' }}>
            <Search size={24} strokeWidth={1.5} style={{ color: 'var(--text-3)', marginBottom: 10 }} />
            <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 6 }}>No matching events</div>
            <p className="muted" style={{ margin: '0 auto 16px', maxWidth: 360 }}>
              No releases matched your current category or search filter.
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

            {/* Balances the 3-column grid on default view when the featured event sits in the hero */}
            {!isFiltering && filtered.length % 3 === 2 && (
              <article
                className="event-card"
                onClick={onOpenOrganizer}
                style={{
                  borderStyle: 'dashed',
                  borderColor: 'rgba(255,255,255,0.16)',
                  background: 'transparent',
                  justifyContent: 'center',
                  alignItems: 'center',
                  textAlign: 'center',
                  padding: '36px 28px',
                  gap: 14,
                }}
              >
                <div
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 12,
                    background: 'var(--accent-soft)',
                    border: '1px solid var(--accent-border)',
                    color: 'var(--accent)',
                    display: 'grid',
                    placeItems: 'center',
                  }}
                >
                  <Plus size={20} strokeWidth={1.8} />
                </div>
                <div>
                  <h3 style={{ marginBottom: 6 }}>Launch your own drop</h3>
                  <p className="muted" style={{ margin: 0, maxWidth: 240 }}>
                    Create a tiered seating map with VIP, Gold, and Silver rows in Organizer Studio.
                  </p>
                </div>
                <button
                  className="btn btn-sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenOrganizer();
                  }}
                >
                  Open Organizer Studio
                </button>
              </article>
            )}
          </div>
        )}
      </section>

      {/* Live PostgreSQL Telemetry Proof Band (zero hardcoded metrics) */}
      {stats && (
        <section className="proof-section" aria-label="Live database telemetry">
          <div className="container proof-grid">
            <div>
              <span className="pill accent">
                <ShieldCheck size={12} strokeWidth={1.7} />
                Live from PostgreSQL
              </span>
              <h2 className="proof-title">Built to stay exact when thousands click at once.</h2>
              <p className="page-desc" style={{ marginBottom: 22 }}>
                Every metric on the right is queried directly from PostgreSQL across {stats.totalEvents} events and {stats.simulationRuns} persisted simulation {stats.simulationRuns === 1 ? 'run' : 'runs'}. No cached claims, no static placeholders.
              </p>
              <button
                className="btn btn-primary"
                onClick={() => featured && onOpenChaos(featured.id)}
              >
                Inspect in Chaos Lab
                <ArrowRight size={15} strokeWidth={1.8} />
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
                  Tickets issued · {stats.totalDuplicateReplays} replays · {stats.totalCrashesRecovered} crashes recovered
                </div>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
