import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type {
  EventMetricsSnapshot,
  EventSummary,
  HoldSeatResponse,
  HoldStrategy,
  QueueStatusResponse,
  SeatView,
  TicketView,
} from '../types';

interface Props {
  events: EventSummary[];
  selectedEventId: string;
  onSelectEvent: (id: string) => void;
  seats: SeatView[];
  metrics: EventMetricsSnapshot | null;
  onRefresh: () => void;
}

export function BookingView({
  events,
  selectedEventId,
  onSelectEvent,
  seats,
  metrics,
  onRefresh,
}: Props) {
  const [userId, setUserId] = useState('dhanush-1');
  const [strategy, setStrategy] = useState<HoldStrategy>('POSTGRES_CONDITIONAL');
  const [queueStatus, setQueueStatus] = useState<QueueStatusResponse | null>(null);
  const [activeHold, setActiveHold] = useState<HoldSeatResponse | null>(null);
  const [lastIdemKey, setLastIdemKey] = useState<string | null>(null);
  const [tickets, setTickets] = useState<TicketView[]>([]);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err' | 'warn'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!selectedEventId || !userId.trim()) return;
    api.getQueueStatus(selectedEventId, userId.trim()).then(setQueueStatus).catch(() => {});
  }, [selectedEventId, userId]);

  useEffect(() => {
    if (!userId.trim()) return;
    api.getTickets(userId.trim()).then(setTickets).catch(() => {});
  }, [userId, metrics?.ticketsIssued]);

  const rows = useMemo(() => {
    const map = new Map<string, SeatView[]>();
    for (const s of seats) {
      const list = map.get(s.rowLabel) ?? [];
      list.push(s);
      map.set(s.rowLabel, list);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [seats]);

  const secondsLeft = activeHold
    ? Math.max(0, Math.ceil((new Date(activeHold.expiresAt).getTime() - nowMs) / 1000))
    : 0;

  async function handleJoinQueue() {
    setBusy(true);
    try {
      const res = await api.joinQueue(selectedEventId, userId.trim());
      setQueueStatus(res);
      setBanner({
        kind: res.status === 'ADMITTED' ? 'ok' : 'warn',
        text:
          res.status === 'ADMITTED'
            ? 'Already admitted with signed HMAC token.'
            : `Joined waiting room at position #${res.position}.`,
      });
    } catch (e) {
      setBanner({ kind: 'err', text: (e as Error).message });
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
      setBanner({
        kind: 'ok',
        text: `Promoted ${p.promotedCount} user(s); ${p.remainingWaiting} still waiting.`,
      });
    } catch (e) {
      setBanner({ kind: 'err', text: (e as Error).message });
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
      setLastIdemKey(`pay-${hold.reservationId}`);
      setBanner({
        kind: 'ok',
        text: `Held seat ${hold.seatCode} with fencing token ${hold.holdToken.slice(0, 8)}... (${hold.strategy}).`,
      });
      onRefresh();
    } catch (e) {
      setBanner({ kind: 'err', text: (e as Error).message });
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
      setBanner({ kind: 'warn', text: `Released seat ${activeHold.seatCode} back to AVAILABLE.` });
      setActiveHold(null);
      setLastIdemKey(null);
      onRefresh();
    } catch (e) {
      setBanner({ kind: 'err', text: (e as Error).message });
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
        setBanner({
          kind: 'ok',
          text: res.replayed
            ? `Idempotency replay confirmed seat ${activeHold.seatCode} (0 duplicate charges).`
            : `Confirmed seat ${activeHold.seatCode}. Outbox worker issuing ticket...`,
        });
        setActiveHold(null);
      } else if (res.reservationStatus === 'REFUND_REQUIRED') {
        setBanner({
          kind: 'warn',
          text: 'Hold expired before payment confirmed — marked REFUND_REQUIRED with 0 oversell.',
        });
        setActiveHold(null);
      } else {
        setBanner({ kind: 'warn', text: 'Payment failed — seat returned to AVAILABLE.' });
        setActiveHold(null);
      }
      onRefresh();
      setTimeout(() => {
        api.getTickets(userId.trim()).then(setTickets).catch(() => {});
        onRefresh();
      }, 700);
    } catch (e) {
      setBanner({
        kind: 'err',
        text: `${(e as Error).message} — click "Retry Same Key" to verify idempotent recovery.`,
      });
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="controls-bar">
        <div className="field">
          <label>Event</label>
          <select value={selectedEventId} onChange={(e) => onSelectEvent(e.target.value)}>
            {events.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.name} ({ev.availableSeats}/{ev.totalSeats} free)
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>User ID</label>
          <input
            type="text"
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            placeholder="dhanush-1"
            className="mono"
          />
        </div>
        <div className="field">
          <label>Locking Strategy</label>
          <select value={strategy} onChange={(e) => setStrategy(e.target.value as HoldStrategy)}>
            <option value="POSTGRES_CONDITIONAL">POSTGRES_CONDITIONAL (CAS)</option>
            <option value="POSTGRES_PESSIMISTIC">POSTGRES_PESSIMISTIC (FOR UPDATE)</option>
            <option value="REDIS_GATE_POSTGRES">REDIS_GATE_POSTGRES (Fast-Fail Gate)</option>
          </select>
        </div>
        <button className="btn" onClick={onRefresh}>
          Refresh
        </button>
      </div>

      {metrics && (
        <div className="kpi-strip">
          <div className="kpi ok">
            <div className="label">Available</div>
            <div className="value">{metrics.availableSeats}</div>
          </div>
          <div className="kpi warn">
            <div className="label">Held</div>
            <div className="value">{metrics.heldSeats}</div>
          </div>
          <div className="kpi danger">
            <div className="label">Booked</div>
            <div className="value">{metrics.bookedSeats}</div>
          </div>
          <div className="kpi accent">
            <div className="label">Tickets Issued</div>
            <div className="value">{metrics.ticketsIssued}</div>
          </div>
          <div className="kpi">
            <div className="label">Pending Outbox</div>
            <div className="value">{metrics.pendingOutboxEvents}</div>
          </div>
          <div className={`kpi ${metrics.oversoldSeats === 0 ? 'ok' : 'danger'}`}>
            <div className="label">Oversold Seats</div>
            <div className="value">{metrics.oversoldSeats}</div>
          </div>
        </div>
      )}

      {banner && <div className={`status-banner ${banner.kind}`} style={{ marginBottom: 14 }}>{banner.text}</div>}

      <div className="grid-2">
        <div className="panel">
          <div className="panel-header">
            <div>
              <h2>Interactive Seat Map</h2>
              <div className="panel-sub">Click any green seat to acquire a fenced temporary hold</div>
            </div>
            <span className="badge mono">{seats.length} seats</span>
          </div>

          <div className="stage-banner">STAGE / PODIUM</div>
          <div className="seat-map">
            {rows.map(([rowLabel, rowSeats]) => (
              <div className="seat-row" key={rowLabel}>
                <span className="row-label">{rowLabel}</span>
                {rowSeats.map((s) => {
                  const isMine = activeHold?.seatId === s.id;
                  return (
                    <button
                      key={s.id}
                      className={`seat ${isMine ? 'selected-mine' : s.status}`}
                      disabled={busy || (!isMine && s.status !== 'AVAILABLE')}
                      onClick={() => handleHoldSeat(s)}
                      title={`${s.seatCode} · ${s.section} · v${s.version} · ${s.status}`}
                    >
                      {s.seatCode}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>

          <div className="legend">
            <span className="legend-item">
              <span className="swatch" style={{ background: 'var(--ok-dim)', border: '1px solid var(--ok)' }} />
              Available
            </span>
            <span className="legend-item">
              <span className="swatch" style={{ background: 'var(--warn-dim)', border: '1px solid var(--warn)' }} />
              Held
            </span>
            <span className="legend-item">
              <span className="swatch" style={{ background: 'var(--danger-dim)', border: '1px solid var(--danger)' }} />
              Booked
            </span>
            <span className="legend-item">
              <span className="swatch" style={{ background: 'var(--accent-dim)', border: '1px solid var(--accent)' }} />
              Your Active Hold
            </span>
          </div>
        </div>

        <div className="stack">
          <div className="panel">
            <div className="panel-header">
              <h2>Virtual Waiting Room</h2>
              <span className={`badge ${queueStatus?.status === 'ADMITTED' ? 'ok' : ''}`}>
                {queueStatus?.status ?? 'NOT_JOINED'}
              </span>
            </div>
            <div className="panel-sub" style={{ marginBottom: 10 }}>
              Redis FIFO ZSET · Waiting: <span className="mono">{queueStatus?.queueSize ?? 0}</span> · Admitted:{' '}
              <span className="mono">{queueStatus?.admittedCount ?? 0}</span>
              {queueStatus?.position ? ` · Position: #${queueStatus.position}` : ''}
            </div>
            <div className="row-actions" style={{ marginBottom: 10 }}>
              <button className="btn btn-primary" disabled={busy} onClick={handleJoinQueue}>
                Join Waiting Room
              </button>
              <button className="btn" disabled={busy} onClick={handlePromoteQueue}>
                Promote Batch (+10)
              </button>
            </div>
            {queueStatus?.admissionToken && (
              <div className="token-box">
                HMAC Token: {queueStatus.admissionToken.slice(0, 44)}...
              </div>
            )}
          </div>

          <div className="panel">
            <div className="panel-header">
              <h2>Active Hold &amp; Payment Simulator</h2>
              {activeHold && <span className="badge mono">{secondsLeft}s left</span>}
            </div>
            {!activeHold ? (
              <div className="panel-sub">Select an available seat to hold it and test payment / crash flows.</div>
            ) : (
              <div className="stack">
                <div className="status-banner">
                  Seat <strong className="mono">{activeHold.seatCode}</strong> · Token{' '}
                  <span className="mono">{activeHold.holdToken.slice(0, 10)}...</span> · Strategy{' '}
                  <span className="mono">{activeHold.strategy}</span>
                </div>
                <div className="row-actions">
                  <button className="btn btn-ok" disabled={busy} onClick={() => handlePayment(true, false)}>
                    Pay &amp; Confirm
                  </button>
                  <button className="btn btn-warn" disabled={busy} onClick={() => handlePayment(false, false)}>
                    Simulate Failure
                  </button>
                  <button className="btn btn-danger" disabled={busy} onClick={() => handlePayment(true, true)}>
                    Crash After Commit
                  </button>
                  <button className="btn" disabled={busy} onClick={handleRelease}>
                    Release Hold
                  </button>
                </div>
                {lastIdemKey && (
                  <button
                    className="btn"
                    disabled={busy}
                    onClick={() => handlePayment(true, false, lastIdemKey)}
                  >
                    Retry Same Idempotency-Key ({lastIdemKey.slice(0, 12)}...)
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="panel">
            <div className="panel-header">
              <h2>Digital Tickets ({userId})</h2>
              <span className="badge ok mono">{tickets.length}</span>
            </div>
            {tickets.length === 0 ? (
              <div className="panel-sub">No tickets issued yet for this user.</div>
            ) : (
              <div className="stack">
                {tickets.map((t) => (
                  <div className="ticket-card" key={t.id}>
                    <div>
                      <div className="ticket-code">{t.ticketCode}</div>
                      <div className="panel-sub">{t.eventName}</div>
                    </div>
                    <span className="badge mono">Seat {t.seatCode}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
