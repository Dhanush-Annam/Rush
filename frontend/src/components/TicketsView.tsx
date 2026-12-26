import { useCallback, useEffect, useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Clock, Lock, MapPin, Printer, RefreshCw, Ticket } from 'lucide-react';
import { ApiError, api, formatTimeShort } from '../api';
import { getDateLockupParts } from '../eventCopy';
import type { EventSummary, TicketView, UserView } from '../types';
import { EventArtwork } from './EventArtwork';

interface Props {
  events?: EventSummary[];
  activeUserId: string;
  user: UserView | null;
  enforceAuth: boolean;
  /** Optional timestamp (epoch ms) set right after checkout so newly confirmed passes appear automatically. */
  justConfirmedAt?: number;
  /** Optional reservation ID to highlight visually when opened from the confirmation card. */
  highlightReservationId?: string | null;
  onOpenAuth: () => void;
  onGoToEvents: () => void;
}

const OUTBOX_POLL_INTERVAL_MS = 700;
const OUTBOX_POLL_MAX_ATTEMPTS = 8;

export function TicketsView({
  events = [],
  activeUserId,
  user,
  enforceAuth,
  justConfirmedAt = 0,
  highlightReservationId = null,
  onOpenAuth,
  onGoToEvents,
}: Props) {
  const [lookupId, setLookupId] = useState(activeUserId);
  const [tickets, setTickets] = useState<TicketView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [awaitingOutbox, setAwaitingOutbox] = useState(false);

  const isAdmin = user?.role === 'ADMIN';
  const authGateRequired = enforceAuth && !user;

  const eventById = useMemo(() => {
    const map = new Map<string, EventSummary>();
    for (const ev of events) map.set(ev.id, ev);
    return map;
  }, [events]);

  useEffect(() => {
    setLookupId(activeUserId);
  }, [activeUserId]);

  const load = useCallback(async (uid: string, silent = false) => {
    if (!uid.trim() || authGateRequired) return [] as TicketView[];
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const list = await api.getTickets(uid.trim());
      setTickets(list);
      if (silent) setError(null);
      return list;
    } catch (err) {
      if (!silent) {
        setTickets([]);
        setError(err instanceof ApiError ? err : new ApiError(0, 'ERROR', (err as Error).message));
      }
      return [] as TicketView[];
    } finally {
      if (!silent) setLoading(false);
    }
  }, [authGateRequired]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const recentCheckout = justConfirmedAt > 0 && Date.now() - justConfirmedAt < 15_000;

    (async () => {
      const initial = await load(lookupId, false);
      if (cancelled || !lookupId.trim() || authGateRequired) return;
      if (!recentCheckout) {
        setAwaitingOutbox(false);
        return;
      }

      if (highlightReservationId && initial.some((t) => t.reservationId === highlightReservationId)) {
        setAwaitingOutbox(false);
        return;
      }

      setAwaitingOutbox(true);
      const baselineCount = initial.length;
      let attempts = 0;
      const poll = async () => {
        if (cancelled || attempts >= OUTBOX_POLL_MAX_ATTEMPTS) {
          if (!cancelled) setAwaitingOutbox(false);
          return;
        }
        attempts += 1;
        const next = await load(lookupId, true);
        if (cancelled) return;
        const foundHighlighted = highlightReservationId
          ? next.some((t) => t.reservationId === highlightReservationId)
          : next.length > baselineCount;
        if (foundHighlighted) {
          setAwaitingOutbox(false);
          return;
        }
        timer = window.setTimeout(poll, OUTBOX_POLL_INTERVAL_MS);
      };
      timer = window.setTimeout(poll, OUTBOX_POLL_INTERVAL_MS);
    })();

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [lookupId, load, justConfirmedAt, highlightReservationId, authGateRequired]);

  const uniqueEventCount = useMemo(
    () => new Set(tickets.map((t) => t.eventId)).size,
    [tickets],
  );

  const sortedTickets = useMemo(() => {
    if (!highlightReservationId) return tickets;
    return [...tickets].sort((a, b) => {
      const aMatch = a.reservationId === highlightReservationId ? 0 : 1;
      const bMatch = b.reservationId === highlightReservationId ? 0 : 1;
      return aMatch - bMatch;
    });
  }, [tickets, highlightReservationId]);

  if (authGateRequired) {
    return (
      <div className="gate-card">
        <Lock size={24} strokeWidth={1.6} style={{ color: 'var(--accent-text)', marginBottom: 14 }} aria-hidden="true" />
        <h1 className="page-title" style={{ fontSize: 28, marginBottom: 8 }}>
          Digital tickets
        </h1>
        <p className="muted" style={{ margin: '0 auto 24px', maxWidth: 420, fontSize: 14, lineHeight: 1.6 }}>
          Sign in to view your confirmed passes and printable QR codes.
        </p>
        <button className="btn btn-primary" onClick={onOpenAuth}>
          <Lock size={15} strokeWidth={1.6} aria-hidden="true" />
          Sign in
        </button>
      </div>
    );
  }

  return (
    <div className="tickets-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Digital tickets</h1>
          <p className="page-desc">
            Your confirmed event passes, ready to show on screen or print at the gate. Simulated demo tickets — no real charges were made.
          </p>
        </div>
        <div className="header-actions no-print">
          {(isAdmin || !user) && (
            <input
              type="text"
              className="mono"
              value={lookupId}
              onChange={(e) => setLookupId(e.target.value)}
              placeholder="Account email"
              aria-label="Ticket holder email"
              style={{ width: 220, maxWidth: '100%' }}
            />
          )}
          <button className="btn" onClick={() => load(lookupId)} disabled={loading}>
            <RefreshCw size={15} strokeWidth={1.6} aria-hidden="true" />
            Refresh
          </button>
          {tickets.length > 0 && (
            <button className="btn btn-primary" onClick={() => window.print()}>
              <Printer size={15} strokeWidth={1.6} aria-hidden="true" />
              Print pass
            </button>
          )}
        </div>
      </div>

      {awaitingOutbox && (
        <div className="notice warn" role="status" data-testid="tickets-pending-notice">
          <Clock size={16} strokeWidth={1.6} aria-hidden="true" />
          <span>Finalizing your newest digital pass… it will appear here automatically once issued.</span>
        </div>
      )}

      {error && (
        <div className="notice bad" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }} role="alert">
          <span>{error.displayMessage}</span>
          {(error.status === 401 || error.status === 403) ? (
            <button className="btn btn-sm btn-primary" onClick={onOpenAuth}>
              <Lock size={14} strokeWidth={1.6} aria-hidden="true" />
              Sign in
            </button>
          ) : (
            <button className="btn btn-sm" onClick={() => load(lookupId)}>
              <RefreshCw size={14} strokeWidth={1.6} aria-hidden="true" />
              Retry
            </button>
          )}
        </div>
      )}

      {loading && tickets.length === 0 ? (
        <div className="empty-state-paper" aria-busy="true">
          <div className="muted">Loading your passes…</div>
        </div>
      ) : !error && tickets.length === 0 && !loading && !awaitingOutbox ? (
        <div className="empty-state-paper">
          <Ticket size={26} strokeWidth={1.5} style={{ color: 'var(--text-3)', marginBottom: 12 }} aria-hidden="true" />
          <div className="empty-state-title">
            No passes yet for {lookupId || 'this account'}
          </div>
          <p className="muted" style={{ margin: '0 auto 22px', maxWidth: 420, lineHeight: 1.6 }}>
            Pick a seat at any upcoming event and complete simulated checkout to receive your printable digital pass.
          </p>
          <button className="btn btn-primary" onClick={onGoToEvents}>
            Browse upcoming events
          </button>
        </div>
      ) : tickets.length > 0 ? (
        <>
          <div className="tickets-summary-bar">
            <span>
              <strong style={{ color: 'var(--text-1)', fontWeight: 600 }}>
                {tickets.length} confirmed {tickets.length === 1 ? 'pass' : 'passes'}
              </strong>
              {' across '}
              {uniqueEventCount} {uniqueEventCount === 1 ? 'event' : 'events'}
            </span>
            <span className="subtle">Show QR code on screen or print for venue entry</span>
          </div>

          <div className="ticket-grid">
            {sortedTickets.map((t) => {
              const evMeta = eventById.get(t.eventId);
              const dateParts = evMeta?.startsAt ? getDateLockupParts(evMeta.startsAt) : null;
              const isHighlighted = Boolean(highlightReservationId && t.reservationId === highlightReservationId);
              const qrPayload = JSON.stringify({
                ticket: t.ticketCode,
                res: t.reservationId,
                seat: t.seatCode,
                uid: t.userId,
              });
              return (
                <article
                  className={`boarding-pass ${isHighlighted ? 'highlighted' : ''}`}
                  key={t.id}
                >
                  <div className="boarding-left">
                    <div className="boarding-art-strip">
                      <EventArtwork
                        slug={evMeta?.slug ?? t.eventName.toLowerCase()}
                        category={evMeta?.category ?? 'CONCERT'}
                        alt=""
                        className="boarding-banner-img"
                      />
                      <div className="boarding-banner-scrim" aria-hidden="true" />
                      <div className="boarding-banner-top">
                        <span className="pass-status-pill">
                          <span className="dot ok" aria-hidden="true" />
                          {isHighlighted ? 'Latest booking' : 'Confirmed pass'}
                        </span>
                        <span className="pass-code-pill mono">{t.ticketCode}</span>
                      </div>
                    </div>

                    <div className="boarding-main">
                      <div className="boarding-head-row">
                        <div className="boarding-title-col">
                          <h2 className="boarding-title">{t.eventName}</h2>
                          <div className="boarding-meta-row">
                            {evMeta?.venue && (
                              <span>
                                <MapPin size={13} strokeWidth={1.6} aria-hidden="true" />
                                {evMeta.venue}
                              </span>
                            )}
                            <span className="subtle">Issued {formatTimeShort(t.issuedAt)}</span>
                          </div>
                        </div>
                        {dateParts && (
                          <div className="date-lockup">
                            <span className="date-lockup-day">{dateParts.day}</span>
                            <span className="date-lockup-my">
                              {dateParts.month} {dateParts.year}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="boarding-fields">
                        <div>
                          <div className="boarding-field-label">Seat</div>
                          <div className="boarding-seat-num mono">{t.seatCode}</div>
                        </div>
                        <div style={{ minWidth: 0 }}>
                          <div className="boarding-field-label">Pass holder</div>
                          <div className="boarding-holder mono" title={t.userId}>
                            {t.userId}
                          </div>
                        </div>
                        <div>
                          <div className="boarding-field-label">Order ref</div>
                          <div className="boarding-field-val mono">
                            {t.reservationId.slice(0, 8).toUpperCase()}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="boarding-stub">
                    <div className="qr-frame">
                      <QRCodeSVG value={qrPayload} size={112} level="M" bgColor="#ffffff" fgColor="#171513" />
                    </div>
                    <div className="boarding-stub-label">Scan at gate</div>
                    <div className="boarding-stub-sub mono">Simulated demo</div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}
