import { useMemo, useState } from 'react';
import {
  ArrowRight,
  Compass,
  MapPin,
  QrCode,
  Search,
  Ticket,
} from 'lucide-react';
import { formatMoney } from '../api';
import {
  formatEventCategoryLabel,
  formatEventStatusLabel,
  getConsumerEventDescription,
  getDateLockupParts,
  isKnownDemoFixture,
} from '../eventCopy';
import type { EventSummary } from '../types';
import { EventArtwork } from './EventArtwork';

interface Props {
  events: EventSummary[];
  loading: boolean;
  onOpenEvent: (eventId: string) => void;
  onOpenArchitecture: () => void;
}

const CATEGORIES = ['ALL', 'CONCERT', 'FESTIVAL', 'SPORTS', 'WORKSHOP'];

type SortMode = 'soonest' | 'price_asc' | 'availability';

function statusTone(status: string): string {
  if (status === 'LIVE') return 'ok';
  if (status === 'SCHEDULED') return 'warn';
  if (status === 'SOLD_OUT') return 'bad';
  return '';
}

function DateLockup({ iso, variant = 'paper' }: { iso: string; variant?: 'paper' | 'stage' }) {
  const parts = getDateLockupParts(iso);
  return (
    <div className={`date-lockup ${variant}`} aria-label={`${parts.day} ${parts.month} ${parts.year}`}>
      <span className="date-lockup-day">{parts.day}</span>
      <span className="date-lockup-my">
        {parts.month} {parts.year}
      </span>
    </div>
  );
}

export function EventsCatalogView({
  events,
  loading,
  onOpenEvent,
  onOpenArchitecture,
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

  // Asymmetric editorial rhythm: 1 wide spotlight ticket stub + balanced 2-column poster grid.
  const useSpotlightLayout = !isFiltering && sortBy === 'soonest' && filtered.length >= 5;
  const spotlightEvent = useSpotlightLayout
    ? filtered.find((e) => e.status === 'LIVE' && e.availableSeats > 0) ?? filtered[0]
    : null;
  const gridEvents = spotlightEvent
    ? filtered.filter((e) => e.id !== spotlightEvent.id)
    : filtered;

  return (
    <div className="catalog-page">
      {featured && (
        <section className="hero-marquee" aria-label="Featured event">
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
              <div className="hero-status-line">
                <span className={`dot ${statusTone(featured.status)}`} aria-hidden="true" />
                <span>{formatEventStatusLabel(featured.status)}</span>
                <span aria-hidden="true">·</span>
                <span>{formatEventCategoryLabel(featured.category)}</span>
                {isKnownDemoFixture(featured.slug) && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Interactive demo</span>
                  </>
                )}
              </div>

              <h1 className="hero-title">{featured.name}</h1>

              <p className="hero-desc">{getConsumerEventDescription(featured)}</p>

              <div className="hero-actions">
                <button
                  className="btn btn-primary btn-lg"
                  data-testid="hero-event-cta"
                  onClick={() => onOpenEvent(featured.id)}
                >
                  View event &amp; seats
                  <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
                </button>
                <a className="btn btn-stage-outline btn-lg" href="#upcoming-releases">
                  Browse lineup
                </a>
              </div>
            </div>

            <div className="hero-stub-strip" aria-label="Featured event summary">
              <DateLockup iso={featured.startsAt} variant="stage" />
              <div className="hero-stub-divider" aria-hidden="true" />
              <div className="hero-stub-detail">
                <span className="hero-stub-label">Venue</span>
                <span className="hero-stub-value">
                  <MapPin size={14} strokeWidth={1.5} aria-hidden="true" />
                  {featured.venue}
                </span>
              </div>
              <div className="hero-stub-divider" aria-hidden="true" />
              <div className="hero-stub-detail">
                <span className="hero-stub-label">Starting from</span>
                <span className="hero-stub-value mono">
                  {featured.minPriceCents === 0
                    ? 'Free entry'
                    : formatMoney(featured.minPriceCents, featured.currency)}
                </span>
              </div>
              <div className="hero-stub-divider" aria-hidden="true" />
              <div className="hero-stub-detail">
                <span className="hero-stub-label">Seats open</span>
                <span className={`hero-stub-value mono ${featured.availableSeats < 15 ? 'warn-stage' : ''}`}>
                  {featured.availableSeats === 0
                    ? 'Sold out'
                    : `${featured.availableSeats} of ${featured.totalSeats}`}
                </span>
              </div>
            </div>
          </div>
        </section>
      )}

      <section className="promise-strip" aria-label="How Rush works in three steps">
        <div className="container promise-strip-inner">
          <div className="promise-step">
            <Compass size={18} strokeWidth={1.6} className="promise-icon" aria-hidden="true" />
            <div>
              <strong>Discover live events</strong>
              <span>Concerts, matches, festivals, and workshops</span>
            </div>
          </div>
          <div className="promise-step">
            <Ticket size={18} strokeWidth={1.6} className="promise-icon" aria-hidden="true" />
            <div>
              <strong>Pick your exact seat</strong>
              <span>Live seat chart with clear pricing before you confirm</span>
            </div>
          </div>
          <div className="promise-step">
            <QrCode size={18} strokeWidth={1.6} className="promise-icon" aria-hidden="true" />
            <div>
              <strong>Get your digital pass</strong>
              <span>Printable QR ticket ready to show at the gate</span>
            </div>
          </div>
        </div>
      </section>

      <section className="container catalog-body" id="upcoming-releases">
        <div className="section-header-row">
          <div>
            <h2 className="section-heading">Upcoming releases</h2>
            <p className="section-sub">
              Browse the current lineup below. Simulated checkout only — no real charges are ever made.
            </p>
          </div>
          <span className="catalog-count mono">{filtered.length} showing</span>
        </div>

        <div className="filter-bar">
          <div className="filter-tabs-scroll">
            <div className="filter-tabs" role="group" aria-label="Filter by category">
              {CATEGORIES.map((c) => (
                <button
                  key={c}
                  className={`filter-tab ${category === c ? 'active' : ''}`}
                  aria-pressed={category === c}
                  onClick={() => setCategory(c)}
                >
                  {formatEventCategoryLabel(c)}
                </button>
              ))}
            </div>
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
            <div className="search-wrap">
              <Search size={15} strokeWidth={1.6} aria-hidden="true" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search"
                aria-label="Search events or venues"
              />
            </div>
          </div>
        </div>

        {loading && events.length === 0 ? (
          <div className="event-grid-balanced" aria-busy="true">
            {[1, 2, 3, 4].map((k) => (
              <div className="event-skeleton" key={k} />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="empty-state-paper">
            <div className="empty-state-title">No matching events</div>
            <p className="muted" style={{ margin: '0 auto 18px', maxWidth: 360 }}>
              No releases matched your current filter or search term.
            </p>
            <button
              className="btn btn-primary btn-sm"
              onClick={() => {
                setCategory('ALL');
                setQuery('');
              }}
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className="catalog-feed">
            {spotlightEvent && (() => {
              const soldOut = spotlightEvent.status === 'SOLD_OUT' || spotlightEvent.availableSeats === 0;
              return (
                <article
                  className="event-spotlight event-card"
                  key={spotlightEvent.id}
                  onClick={() => onOpenEvent(spotlightEvent.id)}
                >
                  <div className="event-spotlight-media">
                    <EventArtwork
                      slug={spotlightEvent.slug}
                      category={spotlightEvent.category}
                      alt={spotlightEvent.name}
                      className="event-poster-img"
                    />
                  </div>

                  <div className="event-spotlight-stub">
                    <div className="event-spotlight-top">
                      <DateLockup iso={spotlightEvent.startsAt} />
                      <div className="event-meta-inline">
                        <span className={`status-inline ${statusTone(spotlightEvent.status)}`}>
                          <span className={`dot ${statusTone(spotlightEvent.status)}`} aria-hidden="true" />
                          {formatEventStatusLabel(spotlightEvent.status)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatEventCategoryLabel(spotlightEvent.category)}</span>
                      </div>
                    </div>

                    <div className="event-spotlight-copy">
                      <h3 className="event-spotlight-title">{spotlightEvent.name}</h3>
                      <p className="event-spotlight-desc">{getConsumerEventDescription(spotlightEvent)}</p>
                      <div className="event-card-venue">
                        <MapPin size={14} strokeWidth={1.6} aria-hidden="true" />
                        <span>{spotlightEvent.venue} · {spotlightEvent.organizer}</span>
                      </div>
                    </div>

                    <div className="event-card-foot">
                      <div>
                        <div className="event-card-price mono">
                          {spotlightEvent.minPriceCents === 0
                            ? 'Free'
                            : `From ${formatMoney(spotlightEvent.minPriceCents, spotlightEvent.currency)}`}
                        </div>
                        <div className="event-card-avail">
                          {soldOut
                            ? 'Sold out'
                            : `${spotlightEvent.availableSeats} of ${spotlightEvent.totalSeats} seats open`}
                        </div>
                      </div>
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenEvent(spotlightEvent.id);
                        }}
                      >
                        {soldOut ? 'View chart' : 'View event'}
                        <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })()}

            <div className={useSpotlightLayout ? 'event-grid-balanced' : 'event-grid'}>
              {gridEvents.map((ev) => {
                const pct = Math.round((ev.availableSeats / Math.max(1, ev.totalSeats)) * 100);
                const soldOut = ev.status === 'SOLD_OUT' || ev.availableSeats === 0;
                const lowLeft = !soldOut && pct < 25;
                return (
                  <article
                    className="event-card poster-card"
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
                    </div>

                    <div className="event-card-body">
                      <div className="poster-card-head">
                        <DateLockup iso={ev.startsAt} />
                        <div className="poster-card-title-col">
                          <div className="event-meta-inline">
                            <span className={`status-inline ${statusTone(ev.status)}`}>
                              <span className={`dot ${statusTone(ev.status)}`} aria-hidden="true" />
                              {formatEventStatusLabel(ev.status)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{formatEventCategoryLabel(ev.category)}</span>
                          </div>
                          <h3>{ev.name}</h3>
                          <div className="event-card-venue">
                            <MapPin size={13} strokeWidth={1.6} aria-hidden="true" />
                            <span>{ev.venue}</span>
                          </div>
                        </div>
                      </div>

                      <div className="event-card-foot">
                        <div>
                          <div className="event-card-price mono">
                            {ev.minPriceCents === 0 ? 'Free' : `From ${formatMoney(ev.minPriceCents, ev.currency)}`}
                          </div>
                          <div className={`event-card-avail ${lowLeft ? 'low' : soldOut ? 'sold' : ''}`}>
                            {soldOut
                              ? 'Sold out'
                              : lowLeft
                              ? `Only ${ev.availableSeats} left`
                              : `${ev.availableSeats} of ${ev.totalSeats} seats open`}
                          </div>
                        </div>
                        <button
                          className="card-action-link"
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpenEvent(ev.id);
                          }}
                        >
                          <span>{soldOut ? 'View chart' : 'View event'}</span>
                          <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        )}
      </section>

      <section className="case-bridge-section" aria-labelledby="bridge-heading">
        <div className="container case-bridge-inner">
          <div className="case-bridge-copy">
            <h2 id="bridge-heading" className="case-bridge-title">
              Built so two people never get the same seat
            </h2>
            <p className="case-bridge-desc">
              Try booking any event above with simulated checkout and no real charges. Curious about the seat locking, waiting room, payment safety, and crash recovery tests underneath?
            </p>
          </div>
          <div className="case-bridge-actions">
            <button className="btn btn-primary btn-lg" onClick={onOpenArchitecture}>
              How Rush works
              <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
