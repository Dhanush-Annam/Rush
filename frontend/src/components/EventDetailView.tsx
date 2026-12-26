import { useMemo } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  Lock,
  MapPin,
  ShieldCheck,
  Ticket,
  Users,
} from 'lucide-react';
import { formatDateShort, formatMoney } from '../api';
import {
  formatEventCategoryLabel,
  formatEventStatusLabel,
  getConsumerEventDescription,
  getDateLockupParts,
  isKnownDemoFixture,
} from '../eventCopy';
import type { EventSummary, SeatView, UserView } from '../types';
import { EventArtwork } from './EventArtwork';

interface Props {
  event: EventSummary | null;
  loading: boolean;
  seats: SeatView[];
  seatsLoading: boolean;
  holdTtlSeconds: number | null;
  enforceAuth: boolean;
  admissionEnforced: boolean;
  user: UserView | null;
  onBack: () => void;
  onBookSeats: (eventId: string) => void;
  onSignInToBook: (eventId: string) => void;
  onOpenArchitecture: () => void;
}

function statusTone(status: string): string {
  if (status === 'LIVE') return 'ok';
  if (status === 'SCHEDULED') return 'warn';
  if (status === 'SOLD_OUT') return 'bad';
  return '';
}

function toSentence(raw: string): string {
  const s = raw.replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const PREMIUM_TIERS = new Set(['VIP', 'FRONT PIT', 'CLUB LOUNGE', 'FRONT ROW', 'EXECUTIVE']);

function formatEventTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

export function EventDetailView({
  event,
  loading,
  seats,
  seatsLoading,
  holdTtlSeconds,
  enforceAuth,
  admissionEnforced,
  user,
  onBack,
  onBookSeats,
  onSignInToBook,
  onOpenArchitecture,
}: Props) {
  const priceBands = useMemo(() => {
    const map = new Map<string, { section: string; priceCents: number; total: number; available: number }>();
    for (const s of seats) {
      const existing = map.get(s.section);
      if (existing) {
        existing.total += 1;
        if (s.status === 'AVAILABLE') existing.available += 1;
      } else {
        map.set(s.section, {
          section: s.section,
          priceCents: s.priceCents,
          total: 1,
          available: s.status === 'AVAILABLE' ? 1 : 0,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.priceCents - a.priceCents);
  }, [seats]);

  if (loading && !event) {
    return (
      <div className="container site-main-padded" aria-busy="true">
        <div className="event-skeleton" style={{ height: 340 }} />
      </div>
    );
  }

  if (!event) {
    return (
      <div className="container site-main-padded">
        <div className="empty-state-paper">
          <h1 className="page-title" style={{ fontSize: 28, marginBottom: 8 }}>
            Event not found
          </h1>
          <p className="muted" style={{ margin: '0 auto 20px', maxWidth: 420 }}>
            This event may have been removed or the link may be incomplete.
          </p>
          <button className="btn btn-primary" onClick={onBack}>
            <ArrowLeft size={15} strokeWidth={1.6} aria-hidden="true" />
            Browse all events
          </button>
        </div>
      </div>
    );
  }

  const dateParts = getDateLockupParts(event.startsAt);
  const isSoldOut = event.status === 'SOLD_OUT' || event.availableSeats === 0;
  const isUpcoming = event.status === 'SCHEDULED';
  const isEnded = event.status === 'ENDED';
  const holdDurationLabel = holdTtlSeconds
    ? holdTtlSeconds >= 60 && holdTtlSeconds % 60 === 0
      ? `${holdTtlSeconds / 60} ${holdTtlSeconds === 60 ? 'minute' : 'minutes'}`
      : `${holdTtlSeconds} seconds`
    : '2 minutes';

  const needsSignInBeforeBooking = enforceAuth && !user && !isSoldOut && !isEnded;
  const ctaLabel = isSoldOut
    ? 'View seating chart'
    : isUpcoming
    ? 'Preview seating chart'
    : isEnded
    ? 'View seating chart'
    : needsSignInBeforeBooking
    ? 'Sign in to pick a seat'
    : 'Choose your seat';

  return (
    <div className="event-detail-page">
      {/* Printed event poster header band — side-by-side poster photo & bold editorial date lockup */}
      <section className="poster-hero-band">
        <div className="container">
          <button type="button" className="poster-back-btn" onClick={onBack}>
            <ArrowLeft size={15} strokeWidth={1.6} aria-hidden="true" />
            <span>All events</span>
          </button>

          <div className="poster-hero-grid">
            <div className="poster-hero-copy">
              <div className="poster-status-row">
                <span className={`dot ${statusTone(event.status)}`} aria-hidden="true" />
                <span>{formatEventStatusLabel(event.status)}</span>
                <span aria-hidden="true">·</span>
                <span>{formatEventCategoryLabel(event.category)}</span>
                {isKnownDemoFixture(event.slug) && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Demo event</span>
                  </>
                )}
              </div>

              <h1 className="poster-hero-title">{event.name}</h1>

              <div className="poster-hero-facts">
                <div className="date-lockup stage">
                  <span className="date-lockup-day">{dateParts.day}</span>
                  <span className="date-lockup-my">
                    {dateParts.month} {dateParts.year}
                  </span>
                </div>
                <div className="hero-stub-divider" aria-hidden="true" />
                <div className="poster-fact-stack">
                  <span className="poster-fact-primary">
                    <MapPin size={15} strokeWidth={1.6} aria-hidden="true" />
                    {event.venue}
                  </span>
                  <span className="poster-fact-secondary">
                    {dateParts.weekday} · {formatEventTime(event.startsAt)}
                    {event.organizer ? ` · ${event.organizer}` : ''}
                  </span>
                </div>
              </div>
            </div>

            <div className="poster-hero-art">
              <EventArtwork
                slug={event.slug}
                category={event.category}
                alt={event.name}
                className="poster-hero-img"
                eager
              />
            </div>
          </div>
        </div>
      </section>

      <div className="container event-detail-body">
        <div className="event-detail-grid">
          <div className="event-detail-main">
            <section className="event-detail-section" aria-labelledby="detail-about-heading">
              <h2 id="detail-about-heading" className="detail-section-title">About this event</h2>
              <p className="detail-copy">{getConsumerEventDescription(event)}</p>
            </section>

            <section className="event-detail-section" aria-labelledby="detail-tiers-heading">
              <div className="detail-section-head">
                <div>
                  <h2 id="detail-tiers-heading" className="detail-section-title">Seating &amp; price bands</h2>
                  <p className="subtle" style={{ margin: '4px 0 0' }}>
                    Live seat counts by section · single seat held per checkout
                  </p>
                </div>
                <span className="detail-total-tag mono">
                  {isSoldOut ? 'Sold out' : `${event.availableSeats} / ${event.totalSeats} open`}
                </span>
              </div>

              {seatsLoading && priceBands.length === 0 ? (
                <div className="empty-state-paper" style={{ padding: '24px' }} aria-busy="true">
                  <span className="muted">Loading seating sections…</span>
                </div>
              ) : priceBands.length === 0 ? (
                <div className="price-band-row">
                  <div className="price-band-info">
                    <div className="price-band-name">General seating</div>
                    <div className="subtle">
                      {isSoldOut ? 'Currently sold out' : `${event.availableSeats} of ${event.totalSeats} seats open`}
                    </div>
                  </div>
                  <div className="price-band-price-col">
                    <div className="price-band-amount mono">
                      {event.minPriceCents === 0
                        ? 'Free'
                        : `${formatMoney(event.minPriceCents, event.currency)} – ${formatMoney(event.maxPriceCents, event.currency)}`}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="price-band-list">
                  {priceBands.map((band) => {
                    const pct = Math.round((band.available / Math.max(1, band.total)) * 100);
                    const isPremium = PREMIUM_TIERS.has(band.section);
                    const isFull = band.available === 0;
                    const isLow = !isFull && pct < 25;
                    return (
                      <div className={`price-band-row ${isFull ? 'is-full' : ''}`} key={band.section}>
                        <div className="price-band-info">
                          <div className="price-band-title-row">
                            <span className={`band-dot ${isFull ? 'full' : isPremium ? 'vip' : isLow ? 'low' : 'open'}`} aria-hidden="true" />
                            <span className="price-band-name">{toSentence(band.section)}</span>
                            {isPremium && !isFull && <span className="band-premium-label">Premium</span>}
                          </div>
                          <div className="price-band-meter-row">
                            <span className={`price-band-avail ${isFull ? 'full' : isLow ? 'low' : ''}`}>
                              {isFull ? 'Sold out' : isLow ? `Only ${band.available} left` : `${band.available} of ${band.total} open`}
                            </span>
                            <div className="price-band-bar" aria-hidden="true">
                              <div
                                className={`price-band-bar-fill ${isFull ? 'bad' : isLow ? 'warn' : isPremium ? 'accent' : 'open'}`}
                                style={{ width: `${isFull ? 0 : Math.max(6, pct)}%` }}
                              />
                            </div>
                          </div>
                        </div>
                        <div className="price-band-price-col">
                          <div className="price-band-amount mono">
                            {band.priceCents === 0 ? 'Free' : formatMoney(band.priceCents, event.currency)}
                          </div>
                          {band.priceCents > 0 && <div className="subtle">per seat</div>}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="event-detail-section" aria-labelledby="detail-rules-heading">
              <h2 id="detail-rules-heading" className="detail-section-title">Good to know before booking</h2>
              <ul className="detail-rules-list">
                <li>
                  <Users size={17} strokeWidth={1.6} className="detail-rule-icon" aria-hidden="true" />
                  <div>
                    <strong>One seat per checkout</strong>
                    <p>Hold and confirm one seat at a time, up to {event.maxSeatsPerUser} {event.maxSeatsPerUser === 1 ? 'seat' : 'seats'} per account for this event.</p>
                  </div>
                </li>
                <li>
                  <Clock size={17} strokeWidth={1.6} className="detail-rule-icon" aria-hidden="true" />
                  <div>
                    <strong>Exclusive {holdDurationLabel} hold</strong>
                    <p>Your chosen seat stays locked for you until the countdown expires or you release it.</p>
                  </div>
                </li>
                {admissionEnforced && (
                  <li>
                    <Ticket size={17} strokeWidth={1.6} className="detail-rule-icon" aria-hidden="true" />
                    <div>
                      <strong>Waiting room enabled</strong>
                      <p>Visitors are admitted in arrival order before holding seats so drops stay fair and responsive.</p>
                    </div>
                  </li>
                )}
                <li>
                  <ShieldCheck size={17} strokeWidth={1.6} className="detail-rule-icon" aria-hidden="true" />
                  <div>
                    <strong>Simulated demo checkout</strong>
                    <p>
                      No real payment or charge is ever processed.{' '}
                      <button type="button" className="inline-text-link" onClick={onOpenArchitecture}>
                        Read how Rush works
                      </button>
                      .
                    </p>
                  </div>
                </li>
              </ul>
            </section>
          </div>

          <aside className="sticky-col" aria-label="Ticket action panel">
            <div className="ticket-stub-card detail-action-stub">
              <div className="detail-action-top">
                <div className="detail-price-header">
                  <div>
                    <div className="subtle">{event.minPriceCents === 0 ? 'Admission' : 'Tickets from'}</div>
                    <div className="detail-price-num">
                      {event.minPriceCents === 0 ? 'Free' : formatMoney(event.minPriceCents, event.currency)}
                    </div>
                  </div>
                  <span className={`tag ${statusTone(event.status)}`}>
                    <span className={`dot ${statusTone(event.status)}`} aria-hidden="true" />
                    {formatEventStatusLabel(event.status)}
                  </span>
                </div>

                {needsSignInBeforeBooking ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-lg detail-cta-btn"
                    data-testid="event-detail-cta"
                    onClick={() => onSignInToBook(event.id)}
                  >
                    <Lock size={16} strokeWidth={1.6} aria-hidden="true" />
                    {ctaLabel}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`btn btn-lg detail-cta-btn ${isSoldOut || isEnded ? '' : 'btn-primary'}`}
                    data-testid="event-detail-cta"
                    onClick={() => onBookSeats(event.id)}
                  >
                    {ctaLabel}
                    <ArrowRight size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                )}

                <p className="detail-demo-note">
                  Interactive demo · simulated payment only, no real charges.
                </p>
              </div>

              <div className="ticket-perf-horizontal" aria-hidden="true" />

              <div className="detail-action-bottom">
                <dl className="detail-spec-list">
                  <div className="detail-spec-row">
                    <dt>Availability</dt>
                    <dd className="mono">
                      {isSoldOut
                        ? '0 seats left'
                        : isUpcoming
                        ? `Opens ${formatDateShort(event.saleStartsAt)}`
                        : `${event.availableSeats} / ${event.totalSeats} open`}
                    </dd>
                  </div>
                  <div className="detail-spec-row">
                    <dt>Order limit</dt>
                    <dd>1 seat per checkout</dd>
                  </div>
                  <div className="detail-spec-row">
                    <dt>Account cap</dt>
                    <dd className="mono">{event.maxSeatsPerUser} max</dd>
                  </div>
                  <div className="detail-spec-row">
                    <dt>Seat hold</dt>
                    <dd className="mono">{holdDurationLabel}</dd>
                  </div>
                </dl>
              </div>
            </div>
          </aside>
        </div>
      </div>

      {/* Sticky mobile bottom action bar */}
      <div className="mobile-checkout-bar" role="region" aria-label="Event booking bar">
        <div className="mobile-checkout-info">
          <div className="mobile-checkout-primary mono">
            {event.minPriceCents === 0 ? 'Free entry' : `From ${formatMoney(event.minPriceCents, event.currency)}`}
          </div>
          <div className="mobile-checkout-sub">
            {isSoldOut ? 'Sold out' : `${event.availableSeats} open · Cap ${event.maxSeatsPerUser}/acct`}
          </div>
        </div>
        <div className="mobile-checkout-actions">
          <button
            type="button"
            className={`btn ${isSoldOut || isEnded ? '' : 'btn-primary'}`}
            onClick={() => (needsSignInBeforeBooking ? onSignInToBook(event.id) : onBookSeats(event.id))}
          >
            {isSoldOut ? 'View chart' : needsSignInBeforeBooking ? 'Sign in' : 'Pick a seat'}
          </button>
        </div>
      </div>
    </div>
  );
}
