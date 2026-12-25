import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clock,
  CreditCard,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Ticket,
  Users,
} from 'lucide-react';
import { ApiError, api, formatDateShort, formatMoney } from '../api';
import type {
  EventMetricsSnapshot,
  EventSummary,
  HoldSeatResponse,
  HoldStrategy,
  QueueStatusResponse,
  SeatView,
  UserView,
} from '../types';
import { EventArtwork } from './EventArtwork';

interface Props {
  events: EventSummary[];
  selectedEventId: string;
  onSelectEvent: (id: string) => void;
  seats: SeatView[];
  metrics: EventMetricsSnapshot | null;
  liveFeed: { id: number; seatId: string; status: string; ts: string }[];
  activeUserId: string;
  user: UserView | null;
  holdTtlSeconds: number | null;
  chaosEnabled: boolean;
  onOpenAuth: () => void;
  onRefresh: () => void;
  onBackToCatalog: () => void;
  onOpenTickets: () => void;
}

const PREMIUM_TIERS = new Set(['VIP', 'FRONT PIT', 'CLUB LOUNGE', 'FRONT ROW', 'EXECUTIVE']);

function errMsg(err: unknown): string {
  return err instanceof ApiError ? err.displayMessage : (err as Error).message;
}

export function VenueBookingView({
  events,
  selectedEventId,
  onSelectEvent,
  seats,
  metrics,
  liveFeed,
  activeUserId,
  user,
  holdTtlSeconds,
  chaosEnabled,
  onOpenAuth,
  onRefresh,
  onBackToCatalog,
  onOpenTickets,
}: Props) {
  const [userId, setUserId] = useState(activeUserId);
  const [strategy, setStrategy] = useState<HoldStrategy>('POSTGRES_CONDITIONAL');
  const [queueStatus, setQueueStatus] = useState<QueueStatusResponse | null>(null);
  const [activeHold, setActiveHold] = useState<HoldSeatResponse | null>(null);
  const [lastIdemKey, setLastIdemKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn' | 'bad'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());
  const [holdTotalSec, setHoldTotalSec] = useState(120);
  const [hoveredSeat, setHoveredSeat] = useState<SeatView | null>(null);
  const [engineDrawerOpen, setEngineDrawerOpen] = useState(false);

  const selectedEvent = events.find((e) => e.id === selectedEventId) ?? null;
  const isAdmin = user?.role === 'ADMIN';
  const holdStorageKey = `rush_active_hold:${selectedEventId}:${userId.trim()}`;

  useEffect(() => {
    setUserId(activeUserId);
  }, [activeUserId]);

  useEffect(() => {
    setNotice(null);
    setQueueStatus(null);
    setLastIdemKey(null);
    setActiveHold(null);
  }, [selectedEventId]);

  useEffect(() => {
    if (!selectedEventId || !userId.trim()) return;
    try {
      const raw = sessionStorage.getItem(holdStorageKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as HoldSeatResponse;
      if (new Date(saved.expiresAt).getTime() > Date.now()) {
        setActiveHold(saved);
        setLastIdemKey(`pay-${saved.reservationId}`);
      } else {
        sessionStorage.removeItem(holdStorageKey);
      }
    } catch {
      sessionStorage.removeItem(holdStorageKey);
    }
  }, [holdStorageKey, selectedEventId, userId]);

  useEffect(() => {
    if (!selectedEventId || !userId.trim()) return;
    try {
      if (activeHold) {
        sessionStorage.setItem(holdStorageKey, JSON.stringify(activeHold));
      } else {
        sessionStorage.removeItem(holdStorageKey);
      }
    } catch {
      // ignore storage quota errors
    }
  }, [activeHold, holdStorageKey, selectedEventId, userId]);

  useEffect(() => {
    if (!activeHold) return;
    setNowMs(Date.now());
    const t = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(t);
  }, [activeHold]);

  const secondsLeft = activeHold
    ? Math.max(0, Math.ceil((new Date(activeHold.expiresAt).getTime() - nowMs) / 1000))
    : 0;

  useEffect(() => {
    if (activeHold && new Date(activeHold.expiresAt).getTime() <= nowMs) {
      const expiredCode = activeHold.seatCode;
      setActiveHold(null);
      setNotice({
        kind: 'warn',
        text: `Hold on seat ${expiredCode} expired and was returned to inventory.`,
      });
      onRefresh();
    }
  }, [activeHold, nowMs, onRefresh]);

  useEffect(() => {
    if (!selectedEventId || !userId.trim()) return;
    api.getQueueStatus(selectedEventId, userId.trim()).then(setQueueStatus).catch(() => {});
  }, [selectedEventId, userId]);

  const sections = useMemo(() => {
    const secMap = new Map<string, { priceCents: number; rows: Map<string, SeatView[]> }>();
    for (const s of seats) {
      if (!secMap.has(s.section)) {
        secMap.set(s.section, { priceCents: s.priceCents, rows: new Map() });
      }
      const entry = secMap.get(s.section)!;
      const row = entry.rows.get(s.rowLabel) ?? [];
      row.push(s);
      entry.rows.set(s.rowLabel, row);
    }
    return Array.from(secMap.entries()).map(([name, val]) => ({
      name,
      priceCents: val.priceCents,
      rows: Array.from(val.rows.entries()).sort(([a], [b]) => a.localeCompare(b)),
    }));
  }, [seats]);

  const hasPremiumTier = useMemo(
    () => seats.some((s) => PREMIUM_TIERS.has(s.section)),
    [seats],
  );

  const seatCodeById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of seats) map.set(s.id, s.seatCode);
    return map;
  }, [seats]);

  const holdPct = activeHold ? Math.min(100, Math.max(0, (secondsLeft / Math.max(1, holdTotalSec)) * 100)) : 0;

  async function handleJoinQueue() {
    setBusy(true);
    try {
      const res = await api.joinQueue(selectedEventId, userId.trim());
      setQueueStatus(res);
      setNotice({
        kind: res.status === 'ADMITTED' ? 'ok' : 'warn',
        text:
          res.status === 'ADMITTED'
            ? 'Admitted with signed HMAC token.'
            : `Joined FIFO waiting room at position #${res.position}.`,
      });
    } catch (e) {
      setNotice({ kind: 'bad', text: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  async function handlePromoteQueue() {
    setBusy(true);
    try {
      const p = await api.promoteQueue(selectedEventId, 10);
      const q = await api.getQueueStatus(selectedEventId, userId.trim());
      setQueueStatus(q);
      setNotice({
        kind: 'ok',
        text: `Promoted ${p.promotedCount} user(s); ${p.remainingWaiting} still waiting.`,
      });
    } catch (e) {
      setNotice({ kind: 'bad', text: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  async function handleHoldSeat(seat: SeatView) {
    if (seat.status !== 'AVAILABLE' && activeHold?.seatId !== seat.id) return;
    setBusy(true);
    try {
      const hold = await api.holdSeat(
        {
          eventId: selectedEventId,
          seatId: seat.id,
          userId: userId.trim(),
          strategy,
        },
        queueStatus?.admissionToken,
      );
      setActiveHold(hold);
      setHoldTotalSec(Math.max(30, Math.ceil((new Date(hold.expiresAt).getTime() - Date.now()) / 1000)));
      setLastIdemKey(`pay-${hold.reservationId}`);
      setNotice({
        kind: 'ok',
        text: `Seat ${hold.seatCode} is reserved for you. Complete checkout before the timer runs out.`,
      });
      onRefresh();
    } catch (e) {
      setNotice({ kind: 'bad', text: errMsg(e) });
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleRelease() {
    if (!activeHold) return;
    setBusy(true);
    try {
      await api.releaseHold(activeHold.reservationId, activeHold.userId, activeHold.holdToken);
      setNotice({ kind: 'warn', text: `Released seat ${activeHold.seatCode} back to inventory.` });
      setActiveHold(null);
      setLastIdemKey(null);
      onRefresh();
    } catch (e) {
      setNotice({ kind: 'bad', text: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  async function handlePayment(succeed: boolean, crashAfterCommit: boolean, forceRetryKey?: string) {
    if (!activeHold) return;
    const key = forceRetryKey ?? lastIdemKey ?? `pay-${activeHold.reservationId}`;
    setLastIdemKey(key);
    setBusy(true);
    try {
      const res = await api.submitPayment(key, {
        reservationId: activeHold.reservationId,
        holdToken: activeHold.holdToken,
        userId: activeHold.userId,
        providerPaymentId: key,
        succeed,
        failureReason: succeed ? undefined : 'USER_DECLINED',
        crashAfterCommit,
      });
      if (res.reservationStatus === 'CONFIRMED') {
        setNotice({
          kind: 'ok',
          text: res.replayed
            ? `Payment replayed idempotently — seat ${activeHold.seatCode} confirmed with zero duplicate charge.`
            : `Order confirmed for seat ${activeHold.seatCode}. Your digital pass is ready under My tickets.`,
        });
        setActiveHold(null);
      } else if (res.reservationStatus === 'REFUND_REQUIRED') {
        setNotice({
          kind: 'warn',
          text: 'Hold expired before payment arrived — flagged REFUND_REQUIRED with zero oversell.',
        });
        setActiveHold(null);
      } else {
        setNotice({ kind: 'warn', text: 'Payment declined — seat returned to available inventory.' });
        setActiveHold(null);
      }
      onRefresh();
    } catch (e) {
      setNotice({
        kind: 'bad',
        text: `${errMsg(e)} — open Engine controls to retry with the same idempotency key.`,
      });
      setEngineDrawerOpen(true);
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {/* Full-bleed compact event banner */}
      <section className="booking-hero-band">
        {selectedEvent && (
          <EventArtwork
            slug={selectedEvent.slug}
            category={selectedEvent.category}
            alt={selectedEvent.name}
            className="booking-hero-img"
            eager
          />
        )}
        <div className="booking-hero-scrim" aria-hidden="true" />

        <div className="container booking-hero-inner">
          <div>
            <button
              className="btn btn-sm btn-glass"
              style={{ marginBottom: 12 }}
              onClick={onBackToCatalog}
            >
              <ArrowLeft size={13} strokeWidth={1.6} />
              All events
            </button>
            <h1 className="page-title" style={{ color: '#fff' }}>
              {selectedEvent?.name ?? 'Select event'}
            </h1>
            <p className="page-desc" style={{ color: 'rgba(245,246,248,0.8)' }}>
              {selectedEvent
                ? `${selectedEvent.venue} · ${formatDateShort(selectedEvent.startsAt)} · Up to ${selectedEvent.maxSeatsPerUser} ${selectedEvent.maxSeatsPerUser === 1 ? 'seat' : 'seats'} per account (1 per checkout)`
                : ''}
            </p>
          </div>

          <div className="row">
            <select
              value={selectedEventId}
              onChange={(e) => onSelectEvent(e.target.value)}
              aria-label="Switch event"
              style={{ minWidth: 230, maxWidth: '100%' }}
            >
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.name}
                </option>
              ))}
            </select>
            <button className="btn btn-glass" onClick={onRefresh}>
              <RefreshCw size={14} strokeWidth={1.6} />
              Refresh
            </button>
          </div>
        </div>
      </section>

      <div className="container site-main-padded">
        {/* Clean hairline stat ribbon instead of 5 boxy cards */}
        {metrics && (
          <div className="stat-ribbon">
            <div className="stat-cell">
              <span className="stat-label">Available</span>
              <span className="stat-value ok">{metrics.availableSeats}</span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">On hold</span>
              <span className="stat-value warn">{metrics.heldSeats}</span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">Sold</span>
              <span className="stat-value">{metrics.bookedSeats}</span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">Passes issued</span>
              <span className="stat-value accent">{metrics.ticketsIssued}</span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">Oversold</span>
              <span className={`stat-value ${metrics.oversoldSeats === 0 ? 'ok' : 'bad'}`}>
                {metrics.oversoldSeats}
              </span>
            </div>
          </div>
        )}

        {notice && <div className={`notice ${notice.kind}`} role="status">{notice.text}</div>}

        <div className="booking-layout">
          {/* Interactive Venue Map */}
          <div className="panel">
            <div className="panel-head">
              <div>
                <h2>Choose your seat</h2>
                <div className="subtle">Live updates synced automatically · click any open seat to hold it</div>
              </div>
              <span className="pill mono">{seats.length} seats</span>
            </div>

            <div className="venue-canvas">
              <div className="stage-arc-wrap">
                <svg width="420" height="44" viewBox="0 0 420 44" fill="none" style={{ maxWidth: '100%' }} aria-hidden="true">
                  <path
                    d="M20 38 Q210 2 400 38"
                    stroke="rgba(240, 179, 66, 0.65)"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                  <path
                    d="M44 42 Q210 12 376 42"
                    stroke="rgba(255, 255, 255, 0.08)"
                    strokeWidth="1"
                  />
                </svg>
                <div className="stage-caption">STAGE</div>
              </div>

              {sections.map((section) => (
                <div className="seat-section-group" key={section.name}>
                  <div className="seat-section-label">
                    <span>{section.name}</span>
                    <span className="mono">{formatMoney(section.priceCents, selectedEvent?.currency)}</span>
                  </div>
                  {section.rows.map(([rowLabel, rowSeats]) => {
                    const mid = Math.floor(rowSeats.length / 2);
                    return (
                      <div className="seat-row" key={rowLabel}>
                        <span className="row-lbl">{rowLabel}</span>
                        {rowSeats.map((s, idx) => {
                          const isMine = activeHold?.seatId === s.id;
                          return (
                            <span key={s.id} style={{ display: 'inline-flex' }}>
                              {idx === mid && rowSeats.length >= 8 && <span className="aisle" />}
                              <button
                                className={`seat-btn ${
                                  isMine
                                    ? 'mine'
                                    : `${s.status}${PREMIUM_TIERS.has(s.section) ? ' tier-VIP' : ''}`
                                }`}
                                disabled={busy || (!isMine && s.status !== 'AVAILABLE')}
                                onClick={() => handleHoldSeat(s)}
                                onMouseEnter={() => setHoveredSeat(s)}
                                onFocus={() => setHoveredSeat(s)}
                                onMouseLeave={() => setHoveredSeat(null)}
                                aria-label={`Seat ${s.seatCode}, ${s.section}, ${formatMoney(s.priceCents)}, ${isMine ? 'held by you' : s.status.toLowerCase()}`}
                                title={`${s.seatCode} · ${s.section} · ${formatMoney(s.priceCents)}`}
                              >
                                {s.seatNumber}
                              </button>
                            </span>
                          );
                        })}
                        <span className="row-lbl">{rowLabel}</span>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>

            <div className="seat-inspector">
              {hoveredSeat ? (
                <>
                  <div className="row" style={{ gap: 10 }}>
                    <span className="mono" style={{ fontWeight: 600, color: 'var(--accent)' }}>
                      Seat {hoveredSeat.seatCode}
                    </span>
                    <span className="pill">{hoveredSeat.section}</span>
                  </div>
                  <div className="row" style={{ gap: 10 }}>
                    <span className="mono" style={{ fontWeight: 500 }}>
                      {formatMoney(hoveredSeat.priceCents, selectedEvent?.currency)}
                    </span>
                    <span
                      className={`pill ${
                        hoveredSeat.status === 'AVAILABLE'
                          ? 'ok'
                          : hoveredSeat.status === 'HELD'
                          ? 'warn'
                          : ''
                      }`}
                    >
                      {hoveredSeat.status === 'AVAILABLE'
                        ? 'Available'
                        : hoveredSeat.status === 'HELD'
                        ? 'Held'
                        : 'Sold'}
                    </span>
                  </div>
                </>
              ) : (
                <span className="subtle">Hover any seat to inspect its section and price</span>
              )}
            </div>

            <div className="legend">
              {hasPremiumTier && (
                <span className="legend-item">
                  <span className="legend-box" style={{ background: 'rgba(240,179,66,0.18)', border: '1px solid rgba(240,179,66,0.5)' }} />
                  Premium
                </span>
              )}
              <span className="legend-item">
                <span className="legend-box" style={{ background: 'var(--ok-soft)', border: '1px solid var(--ok-border)' }} />
                Available
              </span>
              <span className="legend-item">
                <span className="legend-box" style={{ background: 'var(--warn-soft)', border: '1px solid var(--warn-border)' }} />
                Held
              </span>
              <span className="legend-item">
                <span className="legend-box" style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid var(--border)' }} />
                Sold
              </span>
              <span className="legend-item">
                <span className="legend-box" style={{ background: 'var(--accent)' }} />
                Your hold
              </span>
            </div>
          </div>

          {/* Consumer-First Sticky Checkout Rail */}
          <aside className="sticky-col">
            <div className="panel panel-tight checkout-card">
              <div className="panel-head" style={{ marginBottom: 12 }}>
                <h3 style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                  <CreditCard size={16} strokeWidth={1.6} />
                  Order summary
                </h3>
                {activeHold && (
                  <span className="pill warn mono">
                    <Clock size={11} strokeWidth={1.7} />
                    {secondsLeft}s left
                  </span>
                )}
              </div>

              {!activeHold ? (
                <p className="muted" style={{ margin: '0 0 14px', lineHeight: 1.6 }}>
                  {holdTtlSeconds
                    ? `Select any available seat on the map to lock it exclusively for ${holdTtlSeconds >= 60 && holdTtlSeconds % 60 === 0 ? `${holdTtlSeconds / 60} ${holdTtlSeconds === 60 ? 'minute' : 'minutes'}` : `${holdTtlSeconds} seconds`} while you complete checkout.`
                    : 'Select any available seat on the map to hold it exclusively while you complete checkout.'}
                </p>
              ) : (
                <div className="stack">
                  <div className="progress-track">
                    <div
                      className={`progress-fill ${holdPct < 25 ? 'bad' : holdPct < 50 ? 'warn' : ''}`}
                      style={{ width: `${holdPct}%` }}
                    />
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'baseline',
                      justifyContent: 'space-between',
                      padding: '12px 0',
                      borderBottom: '1px solid var(--border)',
                    }}
                  >
                    <div>
                      <div className="subtle">Selected seat</div>
                      <div className="mono" style={{ fontSize: 22, fontWeight: 600, color: 'var(--accent)' }}>
                        {activeHold.seatCode}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div className="subtle">Total due</div>
                      <div className="mono" style={{ fontSize: 20, fontWeight: 500 }}>
                        {formatMoney(activeHold.priceCents, selectedEvent?.currency)}
                      </div>
                    </div>
                  </div>

                  <div className="stack" style={{ gap: 8 }}>
                    <button
                      className="btn btn-primary"
                      disabled={busy}
                      onClick={() => handlePayment(true, false)}
                    >
                      <ShieldCheck size={15} strokeWidth={1.8} />
                      Confirm &amp; pay {formatMoney(activeHold.priceCents, selectedEvent?.currency)}
                    </button>
                    <button className="btn btn-sm btn-ghost" disabled={busy} onClick={handleRelease}>
                      Release seat
                    </button>
                  </div>
                </div>
              )}

              <button
                className="btn btn-sm"
                style={{ width: '100%', marginTop: 10 }}
                onClick={onOpenTickets}
              >
                <Ticket size={13} strokeWidth={1.6} />
                View my tickets
              </button>
            </div>

            {/* Collapsible Engineering & Chaos Controls Drawer */}
            <button
              className="engine-toggle"
              onClick={() => setEngineDrawerOpen((o) => !o)}
              aria-expanded={engineDrawerOpen}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <SlidersHorizontal size={14} strokeWidth={1.6} />
                Engine &amp; fault controls
              </span>
              {engineDrawerOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
            </button>

            {engineDrawerOpen && (
              <div className="stack">
                <div className="panel panel-tight stack" style={{ gap: 10 }}>
                  <div className="field">
                    <label htmlFor="booking-strategy">Locking strategy</label>
                    <select
                      id="booking-strategy"
                      value={strategy}
                      onChange={(e) => setStrategy(e.target.value as HoldStrategy)}
                    >
                      <option value="POSTGRES_CONDITIONAL">PG Conditional CTE</option>
                      <option value="POSTGRES_PESSIMISTIC">PG Pessimistic Lock</option>
                      <option value="REDIS_GATE_POSTGRES">Redis Gate + PG</option>
                    </select>
                  </div>

                  {activeHold && (
                    <>
                      <div className="code-block" style={{ fontSize: 10.5 }}>
                        token: {activeHold.holdToken.slice(0, 22)}…
                        <br />
                        strategy: {activeHold.strategy}
                      </div>
                      <div className="row">
                        <button
                          className="btn btn-warn btn-sm"
                          style={{ flex: 1 }}
                          disabled={busy}
                          onClick={() => handlePayment(false, false)}
                        >
                          Simulate decline
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          style={{ flex: 1 }}
                          disabled={busy || !chaosEnabled}
                          title={chaosEnabled ? undefined : 'Fault injection is disabled in this environment'}
                          onClick={() => handlePayment(true, true)}
                        >
                          Crash after commit
                        </button>
                      </div>
                      {lastIdemKey && (
                        <button
                          className="btn btn-sm"
                          disabled={busy}
                          onClick={() => handlePayment(true, false, lastIdemKey)}
                        >
                          Retry same idempotency key
                        </button>
                      )}
                    </>
                  )}
                </div>

                <div className="panel panel-tight">
                  <div className="panel-head" style={{ marginBottom: 10 }}>
                    <h3 style={{ fontSize: 14, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Users size={14} strokeWidth={1.6} />
                      Waiting room
                    </h3>
                    <span className={`pill ${queueStatus?.status === 'ADMITTED' ? 'ok' : ''}`}>
                      {queueStatus?.status ?? 'NOT_JOINED'}
                    </span>
                  </div>

                  <div className="field" style={{ marginBottom: 10 }}>
                    <label htmlFor="booking-user-id">Acting user ID</label>
                    <input
                      id="booking-user-id"
                      type="text"
                      className="mono"
                      value={userId}
                      onChange={(e) => setUserId(e.target.value)}
                    />
                  </div>

                  <div className="muted mono" style={{ marginBottom: 10 }}>
                    waiting={queueStatus?.queueSize ?? 0} · admitted={queueStatus?.admittedCount ?? 0}
                    {queueStatus?.position ? ` · pos=#${queueStatus.position}` : ''}
                  </div>

                  <div className="row">
                    <button className="btn btn-sm btn-primary" disabled={busy} onClick={handleJoinQueue}>
                      Join queue
                    </button>
                    {isAdmin ? (
                      <button className="btn btn-sm" disabled={busy} onClick={handlePromoteQueue}>
                        Promote +10
                      </button>
                    ) : (
                      <button className="btn btn-sm" onClick={onOpenAuth}>
                        Admin promote
                      </button>
                    )}
                  </div>
                </div>

                <div className="panel panel-tight">
                  <div className="panel-head" style={{ marginBottom: 10 }}>
                    <h3 style={{ fontSize: 14 }}>Live seat stream</h3>
                    <span className="pill ok">SSE</span>
                  </div>
                  {liveFeed.length === 0 ? (
                    <div className="subtle">Waiting for hold, release, or booking events...</div>
                  ) : (
                    <div className="activity-feed">
                      {liveFeed.map((item) => (
                        <div className="activity-row" key={item.id}>
                          <span>Seat {seatCodeById.get(item.seatId) ?? item.seatId.slice(0, 6)}</span>
                          <span className={`pill ${item.status === 'BOOKED' ? 'ok' : item.status === 'HELD' ? 'warn' : ''}`} style={{ height: 18, fontSize: 10 }}>
                            {item.status}
                          </span>
                          <span className="subtle">{item.ts}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
