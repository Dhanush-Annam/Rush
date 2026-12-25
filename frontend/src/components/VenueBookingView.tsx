import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  CreditCard,
  RefreshCw,
  ShieldCheck,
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

  const selectedEvent = events.find((e) => e.id === selectedEventId) ?? null;
  const isAdmin = user?.role === 'ADMIN';
  const holdStorageKey = `rush_active_hold:${selectedEventId}:${userId.trim()}`;

  useEffect(() => {
    setUserId(activeUserId);
  }, [activeUserId]);

  // Clear transient checkout feedback when switching events.
  useEffect(() => {
    setNotice(null);
    setQueueStatus(null);
    setLastIdemKey(null);
    setActiveHold(null);
  }, [selectedEventId]);

  // Restore unexpired active hold after page reload so checkout state is never lost.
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

  // Run countdown timer ONLY while an active hold exists to avoid wasted background re-renders.
  useEffect(() => {
    if (!activeHold) return;
    setNowMs(Date.now());
    const t = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(t);
  }, [activeHold]);

  const secondsLeft = activeHold
    ? Math.max(0, Math.ceil((new Date(activeHold.expiresAt).getTime() - nowMs) / 1000))
    : 0;

  // Cleanly expire the active hold card once the local countdown elapses.
  useEffect(() => {
    if (activeHold && new Date(activeHold.expiresAt).getTime() <= nowMs) {
      const expiredCode = activeHold.seatCode;
      setActiveHold(null);
      setNotice({
        kind: 'warn',
        text: `Hold on seat ${expiredCode} expired and has been returned to inventory.`,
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
        text: `Seat ${hold.seatCode} locked with fencing token ${hold.holdToken.slice(0, 8)} via ${hold.strategy}.`,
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
            ? `Idempotency replay confirmed seat ${activeHold.seatCode} with zero duplicate charge.`
            : `Confirmed seat ${activeHold.seatCode}. Outbox worker is issuing your QR pass.`,
        });
        setActiveHold(null);
      } else if (res.reservationStatus === 'REFUND_REQUIRED') {
        setNotice({
          kind: 'warn',
          text: 'Hold expired before payment arrived — flagged REFUND_REQUIRED with zero oversell.',
        });
        setActiveHold(null);
      } else {
        setNotice({ kind: 'warn', text: 'Payment declined — seat released back to AVAILABLE.' });
        setActiveHold(null);
      }
      onRefresh();
    } catch (e) {
      setNotice({
        kind: 'bad',
        text: `${errMsg(e)} — click "Retry same idempotency key" to verify idempotent recovery.`,
      });
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <section className="booking-hero">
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

        <div className="booking-hero-left">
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
          <p className="page-desc" style={{ color: 'rgba(244,245,247,0.78)' }}>
            {selectedEvent
              ? `${selectedEvent.venue} · ${formatDateShort(selectedEvent.startsAt)} · Max ${selectedEvent.maxSeatsPerUser} ${selectedEvent.maxSeatsPerUser === 1 ? 'seat' : 'seats'} per person`
              : ''}
          </p>
        </div>

        <div className="booking-hero-actions">
          <select
            value={selectedEventId}
            onChange={(e) => onSelectEvent(e.target.value)}
            aria-label="Select event"
            style={{ width: 260, maxWidth: '100%' }}
          >
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.name}
              </option>
            ))}
          </select>
          <select
            value={strategy}
            onChange={(e) => setStrategy(e.target.value as HoldStrategy)}
            aria-label="Select concurrency strategy"
          >
            <option value="POSTGRES_CONDITIONAL">PG Conditional CTE</option>
            <option value="POSTGRES_PESSIMISTIC">PG Pessimistic Lock</option>
            <option value="REDIS_GATE_POSTGRES">Redis Gate + PG</option>
          </select>
          <button className="btn btn-glass" onClick={onRefresh}>
            <RefreshCw size={14} strokeWidth={1.6} />
            Sync
          </button>
        </div>
      </section>

      {metrics && (
        <div className="kpi-grid">
          <div className="kpi">
            <div className="kpi-label">Available</div>
            <div className="kpi-value ok">{metrics.availableSeats}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Temporarily held</div>
            <div className="kpi-value warn">{metrics.heldSeats}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Confirmed booked</div>
            <div className="kpi-value">{metrics.bookedSeats}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Tickets issued</div>
            <div className="kpi-value accent">{metrics.ticketsIssued}</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Oversold invariant</div>
            <div className={`kpi-value ${metrics.oversoldSeats === 0 ? 'ok' : 'bad'}`}>
              {metrics.oversoldSeats}
            </div>
          </div>
        </div>
      )}

      {notice && <div className={`notice ${notice.kind}`} role="status">{notice.text}</div>}

      <div className="booking-layout">
        <div className="panel">
          <div className="panel-head">
            <div>
              <h2>Venue seating chart</h2>
              <div className="subtle">Real-time SSE updates · click any available seat to lock it</div>
            </div>
            <span className="pill mono">{seats.length} seats</span>
          </div>

          <div className="venue-canvas">
            <div className="stage-arc-wrap">
              <svg width="420" height="44" viewBox="0 0 420 44" fill="none" style={{ maxWidth: '100%' }} aria-hidden="true">
                <path
                  d="M20 38 Q210 2 400 38"
                  stroke="rgba(229, 169, 60, 0.55)"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
                <path
                  d="M44 42 Q210 12 376 42"
                  stroke="rgba(255, 255, 255, 0.08)"
                  strokeWidth="1"
                />
              </svg>
              <div className="stage-caption">STAGE / MAIN FOCUS</div>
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
                              title={`${s.seatCode} · ${s.section} · ${formatMoney(s.priceCents)} · v${s.version} · ${s.status}`}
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
                  <span className="subtle mono">v{hoveredSeat.version}</span>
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
                    {hoveredSeat.status}
                  </span>
                </div>
              </>
            ) : (
              <span className="subtle">Hover any seat to inspect section, price, and lock version</span>
            )}
          </div>

          <div className="legend">
            {hasPremiumTier && (
              <span className="legend-item">
                <span className="legend-box" style={{ background: 'rgba(229,169,60,0.16)', border: '1px solid rgba(229,169,60,0.45)' }} />
                Premium tier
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
              <span className="legend-box" style={{ background: 'rgba(255,255,255,0.03)', border: '1px solid var(--border)' }} />
              Booked
            </span>
            <span className="legend-item">
              <span className="legend-box" style={{ background: 'var(--accent)' }} />
              Your hold
            </span>
          </div>
        </div>

        <aside className="sticky-col">
          <div className="panel panel-tight checkout-card">
            <div className="panel-head" style={{ marginBottom: 10 }}>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <CreditCard size={15} strokeWidth={1.6} />
                Checkout &amp; hold
              </h3>
              {activeHold && (
                <span className="pill warn mono">
                  <Clock size={11} strokeWidth={1.6} />
                  {secondsLeft}s
                </span>
              )}
            </div>

            {!activeHold ? (
              <div className="muted">
                No seat selected. Click any available seat to acquire a fenced temporary hold.
              </div>
            ) : (
              <div className="stack">
                <div className="progress-track">
                  <div
                    className={`progress-fill ${holdPct < 25 ? 'bad' : holdPct < 50 ? 'warn' : ''}`}
                    style={{ width: `${holdPct}%` }}
                  />
                </div>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <div className="subtle">Selected seat</div>
                    <div className="mono" style={{ fontSize: 18, fontWeight: 600, color: 'var(--accent)' }}>
                      {activeHold.seatCode}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div className="subtle">Total due</div>
                    <div className="mono" style={{ fontSize: 16, fontWeight: 500 }}>
                      {formatMoney(activeHold.priceCents, selectedEvent?.currency)}
                    </div>
                  </div>
                </div>

                <div className="code-block" style={{ fontSize: 10.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={activeHold.holdToken}>
                  token: {activeHold.holdToken.slice(0, 24)}…
                  <br />
                  strategy: {activeHold.strategy}
                </div>

                <div className="stack" style={{ gap: 8 }}>
                  <button className="btn btn-primary" disabled={busy} onClick={() => handlePayment(true, false)}>
                    <ShieldCheck size={15} strokeWidth={1.7} />
                    Complete payment
                  </button>
                  <div className="row">
                    <button className="btn btn-warn btn-sm" style={{ flex: 1 }} disabled={busy} onClick={() => handlePayment(false, false)}>
                      Simulate decline
                    </button>
                    <button className="btn btn-danger btn-sm" style={{ flex: 1 }} disabled={busy} onClick={() => handlePayment(true, true)}>
                      Crash after commit
                    </button>
                  </div>
                  {lastIdemKey && (
                    <button className="btn btn-sm" disabled={busy} onClick={() => handlePayment(true, false, lastIdemKey)}>
                      Retry same idempotency key
                    </button>
                  )}
                  <button className="btn btn-sm" disabled={busy} onClick={handleRelease}>
                    Release hold
                  </button>
                </div>
              </div>
            )}

            <button
              className="btn btn-sm"
              style={{ width: '100%', marginTop: 12 }}
              onClick={onOpenTickets}
            >
              <Ticket size={13} strokeWidth={1.6} />
              View issued tickets
            </button>
          </div>

          <div className="panel panel-tight">
            <div className="panel-head" style={{ marginBottom: 10 }}>
              <h3 style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Users size={15} strokeWidth={1.6} />
                Virtual waiting room
              </h3>
              <span className={`pill ${queueStatus?.status === 'ADMITTED' ? 'ok' : ''}`}>
                {queueStatus?.status ?? 'NOT_JOINED'}
              </span>
            </div>

            <div className="field" style={{ marginBottom: 10 }}>
              <label htmlFor="booking-user-id">Acting user identifier</label>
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

            <div className="row" style={{ marginBottom: queueStatus?.admissionToken ? 10 : 0 }}>
              <button className="btn btn-sm btn-primary" disabled={busy} onClick={handleJoinQueue}>
                Join queue
              </button>
              {isAdmin ? (
                <button className="btn btn-sm" disabled={busy} onClick={handlePromoteQueue}>
                  Promote +10
                </button>
              ) : (
                <button className="btn btn-sm" onClick={onOpenAuth} title="Admin sign-in required for manual promotion">
                  Admin promote
                </button>
              )}
            </div>

            {queueStatus?.admissionToken && (
              <div className="code-block">
                hmac={queueStatus.admissionToken.slice(0, 48)}...
              </div>
            )}
          </div>

          <div className="panel panel-tight">
            <div className="panel-head" style={{ marginBottom: 10 }}>
              <h3>Live seat stream</h3>
              <span className="pill ok">SSE</span>
            </div>
            {liveFeed.length === 0 ? (
              <div className="subtle">Waiting for real-time hold, release, or booking events...</div>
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
        </aside>
      </div>
    </div>
  );
}
