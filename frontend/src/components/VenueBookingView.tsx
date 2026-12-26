import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  CreditCard,
  LayoutGrid,
  List,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Ticket,
  Users,
} from 'lucide-react';
import { ApiError, api, formatDateShort, formatMoney } from '../api';
import { formatSeatCapRule, getDateLockupParts } from '../eventCopy';
import { EventArtwork } from './EventArtwork';
import {
  QUEUE_POLL_MAX_ATTEMPTS,
  canUseFaultControls,
  nextQueuePollDelayMs,
  requiresWaitingRoomAdmission,
  shouldContinueQueuePolling,
} from '../queue';
import type {
  EventMetricsSnapshot,
  EventSummary,
  HoldSeatResponse,
  HoldStrategy,
  QueueStatusResponse,
  SeatView,
  UserView,
} from '../types';

interface Props {
  events: EventSummary[];
  selectedEventId: string;
  seats: SeatView[];
  seatsLoading: boolean;
  metrics: EventMetricsSnapshot | null;
  liveFeed: { id: number; seatId: string; status: string; ts: string }[];
  sseState: 'connected' | 'syncing' | 'offline';
  activeUserId: string;
  user: UserView | null;
  holdTtlSeconds: number | null;
  chaosEnabled: boolean;
  enforceAuth: boolean;
  admissionEnforced: boolean;
  webhookSignatureEnforced: boolean;
  demoCheckoutEnabled: boolean;
  queueSignal: number;
  onOpenAuth: () => void;
  onRefresh: () => void;
  onBackToEvent: () => void;
  onBackToCatalog: () => void;
  onOpenTickets: (reservationId?: string) => void;
  onCheckoutConfirmed?: (reservationId: string) => void;
}

interface ConfirmedOrder {
  reservationId: string;
  seatCode: string;
  priceCents: number;
  currency: string;
  eventName: string;
  venue: string;
  startsAt: string;
  replayed: boolean;
  passState: 'issuing' | 'ready' | 'pending';
  ticketCode: string | null;
}

const PREMIUM_TIERS = new Set(['VIP', 'FRONT PIT', 'CLUB LOUNGE', 'FRONT ROW', 'EXECUTIVE']);
const LIST_PAGE_INITIAL = 24;
const TICKET_POLL_INTERVAL_MS = 700;
const TICKET_POLL_MAX_ATTEMPTS = 8;

function errMsg(err: unknown): string {
  return err instanceof ApiError ? err.displayMessage : (err as Error).message;
}

function toSentence(raw: string): string {
  const s = raw.replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return m > 0 ? `${m}:${rem.toString().padStart(2, '0')}` : `${rem}s`;
}

function detectInitialPickerMode(): 'map' | 'list' {
  if (typeof window !== 'undefined' && window.innerWidth < 768) {
    return 'list';
  }
  return 'map';
}

export function VenueBookingView({
  events,
  selectedEventId,
  seats,
  seatsLoading,
  metrics,
  liveFeed,
  sseState,
  activeUserId,
  user,
  holdTtlSeconds,
  chaosEnabled,
  enforceAuth,
  admissionEnforced,
  webhookSignatureEnforced,
  demoCheckoutEnabled,
  queueSignal,
  onOpenAuth,
  onRefresh,
  onBackToEvent,
  onBackToCatalog,
  onOpenTickets,
  onCheckoutConfirmed,
}: Props) {
  const [strategy, setStrategy] = useState<HoldStrategy>('POSTGRES_CONDITIONAL');
  const [queueStatus, setQueueStatus] = useState<QueueStatusResponse | null>(null);
  const [activeHold, setActiveHold] = useState<HoldSeatResponse | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<ConfirmedOrder | null>(null);
  const [lastIdemKey, setLastIdemKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn' | 'bad'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());
  const [holdTotalSec, setHoldTotalSec] = useState(120);
  const [hoveredSeat, setHoveredSeat] = useState<SeatView | null>(null);
  const [adminDrawerOpen, setAdminDrawerOpen] = useState(false);
  const [queuePollAttempt, setQueuePollAttempt] = useState(0);
  const [queueAuthError, setQueueAuthError] = useState(false);

  // Mobile-first dual seat picker state
  const [pickerMode, setPickerMode] = useState<'map' | 'list'>(detectInitialPickerMode);
  const [mapZoomMode, setMapZoomMode] = useState<'fit' | 'zoom'>('zoom');
  const [selectedTier, setSelectedTier] = useState<string>('ALL');
  const [listLimit, setListLimit] = useState(LIST_PAGE_INITIAL);

  const summaryPanelRef = useRef<HTMLDivElement | null>(null);
  const tierTabsRef = useRef<HTMLDivElement | null>(null);
  const [tierScrollEdge, setTierScrollEdge] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });

  const updateTierScrollEdge = useCallback(() => {
    const el = tierTabsRef.current;
    if (!el) return;
    setTierScrollEdge({
      left: el.scrollLeft > 4,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
    });
  }, []);

  const selectedEvent = events.find((e) => e.id === selectedEventId) ?? null;
  const isAdmin = user?.role === 'ADMIN';
  const effectiveUserId = user?.email ?? (enforceAuth ? '' : activeUserId);
  const faultControlsAllowed = canUseFaultControls(chaosEnabled, webhookSignatureEnforced);
  const needsAdmission = requiresWaitingRoomAdmission(admissionEnforced, queueStatus?.status);
  const holdStorageKey = `rush_active_hold:${selectedEventId}:${effectiveUserId}`;

  useEffect(() => {
    setQueueAuthError(false);
    setQueuePollAttempt(0);
  }, [activeUserId]);

  useEffect(() => {
    setNotice(null);
    setQueueStatus(null);
    setLastIdemKey(null);
    setActiveHold(null);
    setConfirmedOrder(null);
    setQueueAuthError(false);
    setQueuePollAttempt(0);
    setSelectedTier('ALL');
    setListLimit(LIST_PAGE_INITIAL);
  }, [selectedEventId]);

  useEffect(() => {
    if (!selectedEventId || !effectiveUserId) return;
    try {
      const raw = sessionStorage.getItem(holdStorageKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as HoldSeatResponse;
      if (new Date(saved.expiresAt).getTime() > Date.now()) {
        const remaining = Math.ceil((new Date(saved.expiresAt).getTime() - Date.now()) / 1000);
        setActiveHold(saved);
        setHoldTotalSec(Math.max(remaining, holdTtlSeconds ?? 120));
        setLastIdemKey(`demo-pay-${saved.reservationId}`);
      } else {
        sessionStorage.removeItem(holdStorageKey);
      }
    } catch {
      sessionStorage.removeItem(holdStorageKey);
    }
  }, [holdStorageKey, selectedEventId, effectiveUserId, holdTtlSeconds]);

  useEffect(() => {
    if (!selectedEventId || !effectiveUserId) return;
    try {
      if (activeHold) {
        sessionStorage.setItem(holdStorageKey, JSON.stringify(activeHold));
      } else {
        sessionStorage.removeItem(holdStorageKey);
      }
    } catch {
      // ignore storage quota errors
    }
  }, [activeHold, holdStorageKey, selectedEventId, effectiveUserId]);

  // Poll real ticket outbox delivery after confirmation so we never fake instant ticket issuance.
  useEffect(() => {
    if (!confirmedOrder || confirmedOrder.passState !== 'issuing' || !effectiveUserId) return;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const checkTicket = async () => {
      attempts += 1;
      try {
        const list = await api.getTickets(effectiveUserId);
        if (cancelled) return;
        const match = list.find((t) => t.reservationId === confirmedOrder.reservationId);
        if (match) {
          setConfirmedOrder((prev) =>
            prev && prev.reservationId === confirmedOrder.reservationId
              ? { ...prev, passState: 'ready', ticketCode: match.ticketCode }
              : prev,
          );
          return;
        }
      } catch {
        // transient network issue during outbox poll; retry until bounded max
      }
      if (cancelled) return;
      if (attempts >= TICKET_POLL_MAX_ATTEMPTS) {
        setConfirmedOrder((prev) =>
          prev && prev.reservationId === confirmedOrder.reservationId
            ? { ...prev, passState: 'pending' }
            : prev,
        );
        return;
      }
      timer = setTimeout(checkTicket, TICKET_POLL_INTERVAL_MS);
    };

    timer = setTimeout(checkTicket, 300);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [confirmedOrder?.reservationId, confirmedOrder?.passState, effectiveUserId]);

  const needsClock =
    Boolean(activeHold) ||
    Boolean(queueStatus?.status === 'ADMITTED' && queueStatus.tokenExpiresAt);

  useEffect(() => {
    if (!needsClock) return;
    setNowMs(Date.now());
    const t = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(t);
  }, [needsClock]);

  const secondsLeft = activeHold
    ? Math.max(0, Math.ceil((new Date(activeHold.expiresAt).getTime() - nowMs) / 1000))
    : 0;

  const admissionSecondsLeft =
    queueStatus?.status === 'ADMITTED' && queueStatus.tokenExpiresAt
      ? Math.max(0, Math.ceil((new Date(queueStatus.tokenExpiresAt).getTime() - nowMs) / 1000))
      : null;
  const admissionExpired = admissionSecondsLeft !== null && admissionSecondsLeft <= 0;
  const queuePollPaused =
    queueStatus?.status === 'WAITING' && queuePollAttempt >= QUEUE_POLL_MAX_ATTEMPTS;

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
    if (!selectedEventId || !effectiveUserId) {
      setQueueStatus(null);
      return;
    }
    let cancelled = false;
    api
      .getQueueStatus(selectedEventId, effectiveUserId)
      .then((q) => {
        if (cancelled) return;
        setQueueStatus((prev) => {
          if (prev?.status === 'WAITING' && q.status === 'ADMITTED') {
            setNotice({
              kind: 'ok',
              text: 'It is your turn. Select any available seat to hold it.',
            });
          }
          return q;
        });
        setQueueAuthError(false);
        if (q.status !== 'WAITING') {
          setQueuePollAttempt(0);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          setQueueAuthError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedEventId, effectiveUserId, queueSignal]);

  useEffect(() => {
    if (!selectedEventId || !effectiveUserId) return;
    if (!shouldContinueQueuePolling(queueStatus?.status, queuePollAttempt, queueAuthError)) {
      return;
    }
    const delay = nextQueuePollDelayMs(queuePollAttempt);
    const timer = setTimeout(() => {
      api
        .getQueueStatus(selectedEventId, effectiveUserId)
        .then((q) => {
          setQueueStatus(q);
          if (q.status === 'ADMITTED') {
            setQueuePollAttempt(0);
            setNotice({
              kind: 'ok',
              text: 'It is your turn. Select any available seat to hold it.',
            });
          } else if (q.status === 'WAITING') {
            setQueuePollAttempt((a) => a + 1);
          } else {
            setQueuePollAttempt(0);
          }
        })
        .catch((err) => {
          if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
            setQueueAuthError(true);
          } else {
            setQueuePollAttempt((a) => a + 1);
          }
        });
    }, delay);
    return () => clearTimeout(timer);
  }, [selectedEventId, effectiveUserId, queueStatus?.status, queuePollAttempt, queueAuthError]);

  const sections = useMemo(() => {
    const secMap = new Map<string, { priceCents: number; rows: Map<string, SeatView[]>; available: number }>();
    for (const s of seats) {
      if (!secMap.has(s.section)) {
        secMap.set(s.section, { priceCents: s.priceCents, rows: new Map(), available: 0 });
      }
      const entry = secMap.get(s.section)!;
      if (s.status === 'AVAILABLE') entry.available += 1;
      const row = entry.rows.get(s.rowLabel) ?? [];
      row.push(s);
      entry.rows.set(s.rowLabel, row);
    }
    return Array.from(secMap.entries()).map(([name, val]) => ({
      name,
      priceCents: val.priceCents,
      available: val.available,
      rows: Array.from(val.rows.entries()).sort(([a], [b]) => a.localeCompare(b)),
    }));
  }, [seats]);

  useEffect(() => {
    if (pickerMode !== 'list') return;
    const raf = requestAnimationFrame(updateTierScrollEdge);
    window.addEventListener('resize', updateTierScrollEdge);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updateTierScrollEdge);
    };
  }, [pickerMode, sections.length, updateTierScrollEdge]);

  const listSeats = useMemo(() => {
    const filtered = selectedTier === 'ALL' ? seats : seats.filter((s) => s.section === selectedTier);
    return [...filtered].sort((a, b) => {
      const score = (s: SeatView) => (activeHold?.seatId === s.id ? 0 : s.status === 'AVAILABLE' ? 1 : s.status === 'HELD' ? 2 : 3);
      const diff = score(a) - score(b);
      if (diff !== 0) return diff;
      if (a.rowLabel !== b.rowLabel) return a.rowLabel.localeCompare(b.rowLabel);
      return a.seatNumber - b.seatNumber;
    });
  }, [seats, selectedTier, activeHold?.seatId]);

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
  const openCount = metrics?.availableSeats ?? seats.filter((s) => s.status === 'AVAILABLE').length;
  const totalCount = metrics?.totalSeats ?? seats.length;
  const isSoldOut = selectedEvent?.status === 'SOLD_OUT' || (totalCount > 0 && openCount === 0 && !activeHold);
  const isUpcoming = selectedEvent?.status === 'SCHEDULED';
  const heldSeatMeta = activeHold ? seats.find((s) => s.id === activeHold.seatId) ?? null : null;

  // Single state-driven queue banner rule:
  // Only show in consumer view when waiting room is actually required, user is WAITING,
  // or user is ADMITTED before they hold a seat (never alongside an active hold countdown!).
  const showQueueBanner = Boolean(
    !activeHold &&
      !confirmedOrder &&
      ((admissionEnforced && !user) ||
        admissionEnforced ||
        queueStatus?.status === 'WAITING' ||
        (queueStatus?.status === 'ADMITTED' && admissionExpired)),
  );

  async function handleJoinQueue() {
    if (enforceAuth && !user) {
      onOpenAuth();
      return;
    }
    if (!effectiveUserId) return;
    setBusy(true);
    try {
      const res = await api.joinQueue(selectedEventId, effectiveUserId);
      setQueueStatus(res);
      setQueueAuthError(false);
      setQueuePollAttempt(0);
      if (res.status === 'WAITING') {
        setNotice({
          kind: 'warn',
          text: `Joined the waiting room at position #${res.position}. Your turn will open automatically.`,
        });
      } else {
        setNotice(null);
      }
    } catch (e) {
      setNotice({ kind: 'bad', text: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  async function handleRecheckQueue() {
    if (!selectedEventId || !effectiveUserId) return;
    setBusy(true);
    try {
      const q = await api.getQueueStatus(selectedEventId, effectiveUserId);
      setQueueStatus(q);
      setQueueAuthError(false);
      setQueuePollAttempt(0);
      if (q.status === 'ADMITTED') {
        setNotice(null);
      }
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
      const q = await api.getQueueStatus(selectedEventId, effectiveUserId);
      setQueueStatus(q);
      setNotice({
        kind: 'ok',
        text: `Promoted ${p.promotedCount} waiting visitor(s); ${p.remainingWaiting} still in queue.`,
      });
    } catch (e) {
      setNotice({ kind: 'bad', text: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  async function handleHoldSeat(seat: SeatView) {
    if (seat.status !== 'AVAILABLE' && activeHold?.seatId !== seat.id) return;
    if (enforceAuth && !user) {
      setNotice({
        kind: 'warn',
        text: 'Sign in to reserve a seat for this event.',
      });
      onOpenAuth();
      return;
    }
    if (needsAdmission || (admissionEnforced && admissionExpired)) {
      setNotice({
        kind: 'warn',
        text:
          queueStatus?.status === 'WAITING'
            ? `Waiting for your turn (position #${queueStatus.position ?? '—'}). Seat selection unlocks automatically.`
            : admissionExpired
            ? 'Your waiting room window expired. Rejoin to continue holding a seat.'
            : 'Join the waiting room first to unlock seat selection.',
      });
      return;
    }
    setBusy(true);
    setConfirmedOrder(null);
    try {
      const hold = await api.holdSeat(
        {
          eventId: selectedEventId,
          seatId: seat.id,
          userId: effectiveUserId,
          strategy,
        },
        queueStatus?.admissionToken,
      );
      setActiveHold(hold);
      setHoldTotalSec(Math.max(30, Math.ceil((new Date(hold.expiresAt).getTime() - Date.now()) / 1000)));
      setLastIdemKey(`demo-pay-${hold.reservationId}`);
      // Clear redundant banner — the active order summary card with countdown tells the story cleanly.
      setNotice(null);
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
      setNotice({ kind: 'warn', text: `Released seat ${activeHold.seatCode} back to available seats.` });
      setActiveHold(null);
      setLastIdemKey(null);
      onRefresh();
    } catch (e) {
      setNotice({ kind: 'bad', text: errMsg(e) });
    } finally {
      setBusy(false);
    }
  }

  async function handleDemoCheckout(simulateDecline: boolean, forceRetryKey?: string) {
    if (!activeHold) return;
    const key = forceRetryKey ?? lastIdemKey ?? `demo-pay-${activeHold.reservationId}`;
    setLastIdemKey(key);
    setBusy(true);
    try {
      const res = await api.demoCheckout(
        {
          reservationId: activeHold.reservationId,
          holdToken: activeHold.holdToken,
          simulateDecline,
        },
        key,
      );
      if (res.reservationStatus === 'CONFIRMED') {
        const order: ConfirmedOrder = {
          reservationId: res.reservationId,
          seatCode: activeHold.seatCode,
          priceCents: activeHold.priceCents,
          currency: selectedEvent?.currency ?? 'INR',
          eventName: selectedEvent?.name ?? 'Event',
          venue: selectedEvent?.venue ?? '',
          startsAt: selectedEvent?.startsAt ?? '',
          replayed: res.replayed,
          passState: 'issuing',
          ticketCode: null,
        };
        setActiveHold(null);
        setNotice(null);
        setConfirmedOrder(order);
        onCheckoutConfirmed?.(res.reservationId);
        // Ensure confirmation is clearly visible on smaller screens without jarring motion.
        if (typeof window !== 'undefined' && window.innerWidth <= 980) {
          setTimeout(() => {
            window.scrollTo({ top: 0, behavior: 'auto' });
          }, 30);
        }
      } else if (res.reservationStatus === 'REFUND_REQUIRED') {
        setNotice({
          kind: 'warn',
          text: 'Your hold expired before checkout completed. The seat was returned and this demo payment was flagged for refund.',
        });
        setActiveHold(null);
      } else {
        setNotice({ kind: 'warn', text: 'Simulated payment declined. Your seat has been released.' });
        setActiveHold(null);
      }
      onRefresh();
    } catch (e) {
      setNotice({ kind: 'bad', text: errMsg(e) });
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleFaultCrashWebhook() {
    if (!activeHold || !faultControlsAllowed || !isAdmin) return;
    const key = lastIdemKey ?? `demo-pay-${activeHold.reservationId}`;
    setLastIdemKey(key);
    setBusy(true);
    try {
      const res = await api.submitPayment(key, {
        reservationId: activeHold.reservationId,
        holdToken: activeHold.holdToken,
        userId: activeHold.userId,
        providerPaymentId: key,
        succeed: true,
        crashAfterCommit: true,
      });
      if (res.reservationStatus === 'CONFIRMED') {
        setNotice({ kind: 'ok', text: `Recovered idempotently for seat ${activeHold.seatCode}.` });
        setActiveHold(null);
      }
      onRefresh();
    } catch (e) {
      setNotice({
        kind: 'bad',
        text: `${errMsg(e)} — retry with the same idempotency key to verify recovery.`,
      });
      setAdminDrawerOpen(true);
      onRefresh();
    } finally {
      setBusy(false);
    }
  }

  const maxCap = selectedEvent?.maxSeatsPerUser ?? 4;
  const bookingStep = confirmedOrder ? 3 : activeHold ? 2 : 1;
  const confirmDateParts = confirmedOrder?.startsAt ? getDateLockupParts(confirmedOrder.startsAt) : null;

  return (
    <div className="booking-view-root">
      {/* Clean matte booking header — full readable title & venue without aggressive truncation */}
      <section className="booking-header-bar">
        <div className="container booking-header-inner">
          <div className="booking-header-utility">
            <button
              type="button"
              className="booking-back-link"
              onClick={onBackToEvent}
              aria-label="Back to event details"
            >
              <ArrowLeft size={15} strokeWidth={1.5} aria-hidden="true" />
              <span>Details</span>
            </button>

            <div className="booking-header-status-mobile">
              {sseState === 'offline' ? (
                <button
                  type="button"
                  className="live-indicator live-indicator-btn"
                  data-testid="sse-status-mobile"
                  onClick={onRefresh}
                  title="Live updates paused — retry connection"
                >
                  <span className="dot bad" aria-hidden="true" />
                  Retry
                </button>
              ) : (
                <span
                  className={`booking-live-dot ${sseState === 'connected' ? 'ok' : 'warn'}`}
                  title="Seat availability updates automatically"
                >
                  <span className={`dot ${sseState === 'connected' ? 'ok' : 'warn'}`} aria-hidden="true" />
                  {sseState === 'connected' ? 'Live' : 'Syncing'}
                </span>
              )}
            </div>
          </div>

          <div className="booking-compact-info">
            <h1 className="booking-event-title compact">{selectedEvent?.name ?? 'Select event'}</h1>
            {selectedEvent && (
              <p className="booking-event-meta compact">
                <span>{selectedEvent.venue}</span>
                <span className="booking-meta-sep" aria-hidden="true">·</span>
                <span className="booking-meta-date">{formatDateShort(selectedEvent.startsAt)}</span>
                <span className="booking-meta-cap-sep" aria-hidden="true">·</span>
                <span className="booking-meta-cap">{formatSeatCapRule(maxCap)}</span>
              </p>
            )}
          </div>

          <div className="booking-compact-status">
            {sseState === 'offline' ? (
              <button
                type="button"
                className="live-indicator live-indicator-btn"
                data-testid="sse-status"
                onClick={onRefresh}
                title="Live updates paused — retry connection"
              >
                <span className="dot bad" aria-hidden="true" />
                Retry
              </button>
            ) : (
              <span
                className={`booking-live-dot ${sseState === 'connected' ? 'ok' : 'warn'}`}
                data-testid="sse-status"
                title="Seat availability updates automatically"
              >
                <span className={`dot ${sseState === 'connected' ? 'ok' : 'warn'}`} aria-hidden="true" />
                {sseState === 'connected' ? 'Live' : 'Syncing'}
              </span>
            )}
          </div>
        </div>
      </section>

      <div className="container booking-page-body compact">
        {/* Focused ticket-stub confirmation moment — hides competing seat picker until intentional "Book another seat" */}
        {confirmedOrder && (
          <section
            className={`confirmation-stage ${confirmedOrder.passState}`}
            role="status"
            aria-live="polite"
            data-testid="booking-confirmation"
          >
            <div className="confirmation-ticket-card">
              <div className="confirmation-art-band">
                <EventArtwork
                  slug={selectedEvent?.slug ?? confirmedOrder.eventName.toLowerCase()}
                  category={selectedEvent?.category ?? 'CONCERT'}
                  alt=""
                  className="confirmation-art-img"
                />
                <div className="confirmation-art-scrim" aria-hidden="true" />
                <div className="confirmation-art-top">
                  <div className={`confirmation-stamp ${confirmedOrder.passState}`} aria-hidden="true">
                    {confirmedOrder.passState === 'ready' ? (
                      <Check size={16} strokeWidth={2.5} />
                    ) : (
                      <Clock size={15} strokeWidth={2} />
                    )}
                  </div>
                  <span className="confirmation-status-label">
                    {confirmedOrder.replayed
                      ? 'Order already confirmed · simulated, no extra charge'
                      : 'Booking confirmed · simulated, no charge'}
                  </span>
                </div>
              </div>

              <div className="confirmation-ticket-body">
                <div className="confirmation-ticket-main">
                  <div className="confirmation-title-row">
                    <div>
                      <h2 className="confirmation-title">
                        Seat {confirmedOrder.seatCode} is yours
                      </h2>
                      <p className="confirmation-meta">
                        {confirmedOrder.eventName}
                        {confirmedOrder.venue ? ` · ${confirmedOrder.venue}` : ''}
                      </p>
                    </div>
                    {confirmDateParts && (
                      <div className="date-lockup">
                        <span className="date-lockup-day">{confirmDateParts.day}</span>
                        <span className="date-lockup-my">
                          {confirmDateParts.month} {confirmDateParts.year}
                        </span>
                      </div>
                    )}
                  </div>

                  {confirmedOrder.passState === 'issuing' && (
                    <div className="confirmation-issuing-rail" aria-hidden="true" />
                  )}

                  <dl className="confirmation-facts-grid">
                    <div>
                      <dt>Seat</dt>
                      <dd className="mono confirmation-seat-val">{confirmedOrder.seatCode}</dd>
                    </div>
                    <div>
                      <dt>Order ref</dt>
                      <dd className="mono">{confirmedOrder.reservationId.slice(0, 8).toUpperCase()}</dd>
                    </div>
                    <div>
                      <dt>Amount (demo)</dt>
                      <dd className="mono">{formatMoney(confirmedOrder.priceCents, confirmedOrder.currency)}</dd>
                    </div>
                    <div className="confirmation-fact-status" data-testid="confirmation-pass-state">
                      <dt>Digital pass</dt>
                      <dd>
                        {confirmedOrder.passState === 'ready' ? (
                          <span className="status-text ok">
                            <span className="dot ok" aria-hidden="true" />
                            <span>
                              Pass ready
                              {confirmedOrder.ticketCode && (
                                <span className="confirmation-ticket-code mono"> · {confirmedOrder.ticketCode}</span>
                              )}
                            </span>
                          </span>
                        ) : confirmedOrder.passState === 'pending' ? (
                          <span className="confirmation-pending-inline">
                            <span className="status-text warn">
                              <span className="dot warn" aria-hidden="true" />
                              Still finalizing pass
                            </span>
                            <button
                              type="button"
                              className="confirmation-retry-link"
                              data-testid="retry-pass-check-btn"
                              onClick={() =>
                                setConfirmedOrder((prev) =>
                                  prev && prev.reservationId === confirmedOrder.reservationId
                                    ? { ...prev, passState: 'issuing' }
                                    : prev,
                                )
                              }
                            >
                              <RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />
                              Check again
                            </button>
                          </span>
                        ) : (
                          <span className="status-text warn">
                            <Clock size={13} strokeWidth={1.6} aria-hidden="true" />
                            Issuing your QR pass…
                          </span>
                        )}
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="confirmation-ticket-stub">
                  <div className="confirmation-stub-caption mono">
                    {confirmedOrder.passState === 'ready'
                      ? 'Ready for entry'
                      : confirmedOrder.passState === 'pending'
                      ? 'Pass pending'
                      : 'Minting pass'}
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-lg confirmation-primary-btn"
                    data-testid="view-qr-ticket-btn"
                    onClick={() => onOpenTickets(confirmedOrder.reservationId)}
                  >
                    <Ticket size={16} strokeWidth={1.6} aria-hidden="true" />
                    {confirmedOrder.passState === 'ready' ? 'View QR ticket' : 'View my tickets'}
                  </button>
                  <div className="confirmation-secondary-actions">
                    {!isSoldOut && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setConfirmedOrder(null)}
                      >
                        Book another seat
                      </button>
                    )}
                    <button type="button" className="btn btn-sm btn-ghost" onClick={onBackToCatalog}>
                      All events
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Deliberate step guide — hidden once booking reaches completed confirmation */}
        {!confirmedOrder && (
          <ol className="booking-steps" aria-label="Booking progress">
            <li className={`booking-step ${bookingStep === 1 ? 'active' : 'done'}`}>
              <span className="booking-step-dot">{bookingStep > 1 ? <Check size={11} strokeWidth={2.5} aria-hidden="true" /> : '1'}</span>
              <span>Pick a seat</span>
            </li>
            <li className="booking-step-line" aria-hidden="true" />
            <li className={`booking-step ${bookingStep === 2 ? 'active' : bookingStep > 2 ? 'done' : ''}`}>
              <span className="booking-step-dot">2</span>
              <span>Confirm order</span>
            </li>
            <li className="booking-step-line" aria-hidden="true" />
            <li className={`booking-step ${bookingStep === 3 ? 'active' : ''}`}>
              <span className="booking-step-dot">3</span>
              <span>Digital pass</span>
            </li>
          </ol>
        )}

        {/* Single actionable notice (errors, warnings, expiry, queue updates) */}
        {notice && (
          <div className={`notice ${notice.kind}`} role="status" data-testid="booking-notice">
            {notice.text}
          </div>
        )}

        {/* State-driven waiting room strip — ONLY shown when admission is actually required or user is waiting */}
        {showQueueBanner && (
          <div className="booking-toolbar">
            <div
              className={`booking-queue-chip ${
                queueStatus?.status === 'ADMITTED' && !admissionExpired ? 'ok' : 'warn'
              }`}
              role="status"
              data-testid="queue-banner"
            >
              <span className="booking-queue-text">
                <Users size={15} strokeWidth={1.5} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
                {enforceAuth && !user ? (
                  <span>Sign in to join the waiting room and reserve a seat.</span>
                ) : queueStatus?.status === 'ADMITTED' && admissionExpired ? (
                  <span>Your waiting room window expired. Rejoin to reserve a seat.</span>
                ) : queueStatus?.status === 'ADMITTED' ? (
                  <span>
                    Waiting room admission active — pick a seat before your window closes
                    {admissionSecondsLeft !== null && (
                      <>
                        {' · '}
                        <span className="mono" data-testid="admission-countdown">
                          Queue window: {formatCountdown(admissionSecondsLeft)}
                        </span>
                      </>
                    )}
                  </span>
                ) : queueStatus?.status === 'WAITING' ? (
                  queuePollPaused ? (
                    <span>
                      Waiting room position #{queueStatus.position ?? '—'} (est. {queueStatus.estimatedWaitSeconds}s). Auto-check paused.
                    </span>
                  ) : (
                    <span>
                      Waiting room position #{queueStatus.position ?? '—'} of {queueStatus.queueSize} (est. {queueStatus.estimatedWaitSeconds}s).
                    </span>
                  )
                ) : (
                  <span>Waiting room required before holding a seat for this release.</span>
                )}
              </span>

              {enforceAuth && !user ? (
                <button className="btn btn-sm btn-primary" onClick={onOpenAuth}>
                  Sign in
                </button>
              ) : queueStatus?.status === 'WAITING' && queuePollPaused ? (
                <button className="btn btn-sm" disabled={busy} onClick={handleRecheckQueue}>
                  <RefreshCw size={14} strokeWidth={1.5} />
                  Check status
                </button>
              ) : queueStatus?.status !== 'ADMITTED' || admissionExpired ? (
                <button
                  className="btn btn-sm btn-primary"
                  data-testid="join-queue-btn"
                  disabled={busy || queueStatus?.status === 'WAITING'}
                  onClick={handleJoinQueue}
                >
                  {queueStatus?.status === 'WAITING'
                    ? 'Waiting…'
                    : admissionExpired
                    ? 'Rejoin waiting room'
                    : 'Join waiting room'}
                </button>
              ) : isAdmin ? (
                <button className="btn btn-sm" disabled={busy} onClick={handlePromoteQueue}>
                  Admit next 10
                </button>
              ) : null}
            </div>
          </div>
        )}

        {!confirmedOrder && (
        <div className="booking-layout">
          <div className="panel seat-picker-panel">
            <div className="seat-map-header">
              <div>
                <h2>Choose your seat</h2>
                <div className="subtle">
                  {seatsLoading && seats.length === 0
                    ? 'Loading seats…'
                    : isSoldOut
                    ? 'Sold out — all seats are currently taken'
                    : isUpcoming
                    ? `Upcoming · ${openCount} seats listed`
                    : `${openCount} of ${totalCount} seats available`}
                </div>
              </div>

              <div className="seat-view-controls">
                {pickerMode === 'map' && (
                  <div className="segmented-toggle" role="group" aria-label="Map scale">
                    <button
                      type="button"
                      className={`segmented-btn ${mapZoomMode === 'fit' ? 'active' : ''}`}
                      aria-pressed={mapZoomMode === 'fit'}
                      onClick={() => setMapZoomMode('fit')}
                    >
                      Fit
                    </button>
                    <button
                      type="button"
                      className={`segmented-btn ${mapZoomMode === 'zoom' ? 'active' : ''}`}
                      aria-pressed={mapZoomMode === 'zoom'}
                      onClick={() => setMapZoomMode('zoom')}
                    >
                      Zoom
                    </button>
                  </div>
                )}

                <div className="segmented-toggle" role="tablist" aria-label="Seat picker mode">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pickerMode === 'map'}
                    className={`segmented-btn ${pickerMode === 'map' ? 'active' : ''}`}
                    onClick={() => setPickerMode('map')}
                  >
                    <LayoutGrid size={14} strokeWidth={1.5} aria-hidden="true" />
                    Map view
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pickerMode === 'list'}
                    className={`segmented-btn ${pickerMode === 'list' ? 'active' : ''}`}
                    onClick={() => setPickerMode('list')}
                  >
                    <List size={14} strokeWidth={1.5} aria-hidden="true" />
                    List view
                  </button>
                </div>
              </div>
            </div>

            {pickerMode === 'map' ? (
              <>
                {mapZoomMode === 'zoom' && (
                  <div className="venue-scroll-hint">Swipe sideways to browse all seats, or switch to List view for larger tap targets.</div>
                )}
                <div
                  className={`venue-canvas ${mapZoomMode === 'fit' ? 'fit-mode' : ''}`}
                  data-testid="seat-grid"
                  aria-busy={seatsLoading}
                >
                  <div className="venue-canvas-inner">
                    <div className="stage-arc-wrap">
                      <svg
                        width="420"
                        height="40"
                        viewBox="0 0 420 40"
                        fill="none"
                        style={{ maxWidth: '100%' }}
                        aria-hidden="true"
                      >
                        <path
                          d="M20 34 Q210 2 400 34"
                          stroke="rgba(168, 108, 0, 0.72)"
                          strokeWidth="3"
                          strokeLinecap="round"
                        />
                        <path
                          d="M44 38 Q210 12 376 38"
                          stroke="rgba(23, 21, 19, 0.12)"
                          strokeWidth="1"
                        />
                      </svg>
                      <div className="stage-caption">STAGE</div>
                    </div>

                    {seatsLoading && seats.length === 0 ? (
                      <div className="muted" style={{ textAlign: 'center', padding: '48px 16px' }}>
                        Loading seating chart…
                      </div>
                    ) : sections.length === 0 ? (
                      <div className="muted" style={{ textAlign: 'center', padding: '48px 16px' }}>
                        No seats are listed for this event yet.
                      </div>
                    ) : null}

                    {sections.map((section) => (
                      <div className="seat-section-group" key={section.name}>
                        <div className="seat-section-label">
                          <span>
                            {toSentence(section.name)} · {section.available} open
                          </span>
                          <span className="mono">{formatMoney(section.priceCents, selectedEvent?.currency)}</span>
                        </div>
                        {section.rows.map(([rowLabel, rowSeats]) => {
                          const mid = Math.floor(rowSeats.length / 2);
                          return (
                            <div className="seat-row" key={rowLabel}>
                              <span className="row-lbl" aria-hidden="true">{rowLabel}</span>
                              {rowSeats.map((s, idx) => {
                                const isMine = activeHold?.seatId === s.id;
                                return (
                                  <Fragment key={s.id}>
                                    {idx === mid && rowSeats.length >= 8 && <span className="aisle" aria-hidden="true" />}
                                    <button
                                      type="button"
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
                                      aria-label={`Seat ${s.seatCode}, ${section.name}, ${formatMoney(s.priceCents, selectedEvent?.currency)}, ${isMine ? 'held by you' : s.status.toLowerCase()}`}
                                      title={`${s.seatCode} · ${toSentence(section.name)} · ${formatMoney(s.priceCents, selectedEvent?.currency)}`}
                                    >
                                      {s.seatNumber}
                                    </button>
                                  </Fragment>
                                );
                              })}
                              <span className="row-lbl" aria-hidden="true">{rowLabel}</span>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="seat-list-view" data-testid="seat-grid" aria-busy={seatsLoading}>
                <div
                  className={`seat-tier-scroll-wrap ${tierScrollEdge.left ? 'fade-left' : ''} ${
                    tierScrollEdge.right ? 'fade-right' : ''
                  }`}
                >
                  <div
                    ref={tierTabsRef}
                    className="seat-tier-tabs"
                    role="tablist"
                    aria-label="Filter seats by section"
                    onScroll={updateTierScrollEdge}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selectedTier === 'ALL'}
                      className={`seat-tier-tab ${selectedTier === 'ALL' ? 'active' : ''}`}
                      onClick={() => {
                        setSelectedTier('ALL');
                        setListLimit(LIST_PAGE_INITIAL);
                      }}
                    >
                      All ({openCount})
                    </button>
                    {sections.map((sec) => (
                      <button
                        key={sec.name}
                        type="button"
                        role="tab"
                        aria-selected={selectedTier === sec.name}
                        className={`seat-tier-tab ${selectedTier === sec.name ? 'active' : ''}`}
                        onClick={() => {
                          setSelectedTier(sec.name);
                          setListLimit(LIST_PAGE_INITIAL);
                        }}
                      >
                        <span>{toSentence(sec.name)}</span>
                        <span className="mono subtle">{formatMoney(sec.priceCents, selectedEvent?.currency)}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {seatsLoading && seats.length === 0 ? (
                  <div className="muted" style={{ textAlign: 'center', padding: '32px 16px' }}>
                    Loading available seats…
                  </div>
                ) : listSeats.length === 0 ? (
                  <div className="muted" style={{ textAlign: 'center', padding: '32px 16px' }}>
                    No seats found in this section.
                  </div>
                ) : (
                  <>
                    <div className="seat-list-grid">
                      {listSeats.slice(0, listLimit).map((s) => {
                        const isMine = activeHold?.seatId === s.id;
                        const stateLabel = isMine
                          ? 'Your hold'
                          : s.status === 'AVAILABLE'
                          ? 'Available'
                          : s.status === 'HELD'
                          ? 'Held'
                          : 'Sold';
                        return (
                          <button
                            key={s.id}
                            type="button"
                            className={`seat-list-item ${
                              isMine
                                ? 'mine'
                                : `${s.status}${PREMIUM_TIERS.has(s.section) ? ' tier-VIP' : ''}`
                            }`}
                            disabled={busy || (!isMine && s.status !== 'AVAILABLE')}
                            onClick={() => handleHoldSeat(s)}
                            onFocus={() => setHoveredSeat(s)}
                            aria-label={`Seat ${s.seatCode}, ${s.section}, ${formatMoney(s.priceCents, selectedEvent?.currency)}, ${isMine ? 'held by you' : s.status.toLowerCase()}`}
                          >
                            <div>
                              <div className="seat-list-code">{s.seatCode}</div>
                              <div className="seat-list-meta">
                                Row {s.rowLabel} · {toSentence(s.section)}
                              </div>
                            </div>
                            <div className="seat-list-right">
                              <div className="seat-list-price">{formatMoney(s.priceCents, selectedEvent?.currency)}</div>
                              <div className="seat-list-state">{stateLabel}</div>
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    {listSeats.length > listLimit && (
                      <button
                        type="button"
                        className="btn seat-list-more-btn"
                        onClick={() => setListLimit((n) => n + LIST_PAGE_INITIAL)}
                      >
                        Show more seats ({listSeats.length - listLimit} remaining)
                      </button>
                    )}
                  </>
                )}
              </div>
            )}

            <div className="seat-inspector" aria-live="polite">
              {hoveredSeat ? (
                <>
                  <div className="row" style={{ gap: 10 }}>
                    <span className="mono" style={{ fontWeight: 600, color: 'var(--accent)' }}>
                      Seat {hoveredSeat.seatCode}
                    </span>
                    <span className="tag">{toSentence(hoveredSeat.section)}</span>
                  </div>
                  <div className="row" style={{ gap: 12 }}>
                    <span className="mono" style={{ fontWeight: 500 }}>
                      {formatMoney(hoveredSeat.priceCents, selectedEvent?.currency)}
                    </span>
                    <span
                      className={`status-text ${
                        activeHold?.seatId === hoveredSeat.id
                          ? 'accent'
                          : hoveredSeat.status === 'AVAILABLE'
                          ? 'ok'
                          : hoveredSeat.status === 'HELD'
                          ? 'warn'
                          : ''
                      }`}
                    >
                      <span
                        className={`dot ${
                          activeHold?.seatId === hoveredSeat.id
                            ? 'warn'
                            : hoveredSeat.status === 'AVAILABLE'
                            ? 'ok'
                            : hoveredSeat.status === 'HELD'
                            ? 'warn'
                            : ''
                        }`}
                        aria-hidden="true"
                      />
                      {activeHold?.seatId === hoveredSeat.id
                        ? 'Your hold'
                        : hoveredSeat.status === 'AVAILABLE'
                        ? 'Available'
                        : hoveredSeat.status === 'HELD'
                        ? 'Held'
                        : 'Sold'}
                    </span>
                  </div>
                </>
              ) : (
                <span className="subtle">Hover, tap, or focus any seat to inspect its section and price.</span>
              )}
            </div>

            <div className="legend" aria-label="Seat status legend">
              {hasPremiumTier && (
                <span className="legend-item">
                  <span className="legend-box vip" aria-hidden="true">★</span>
                  Premium
                </span>
              )}
              <span className="legend-item">
                <span className="legend-box avail" aria-hidden="true" />
                Available
              </span>
              <span className="legend-item">
                <span className="legend-box held" aria-hidden="true" />
                Held (striped)
              </span>
              <span className="legend-item">
                <span className="legend-box sold" aria-hidden="true">×</span>
                Sold
              </span>
              <span className="legend-item">
                <span className="legend-box mine" aria-hidden="true">✓</span>
                Your hold
              </span>
            </div>
          </div>

          <aside className="sticky-col" id="order-summary-panel" ref={summaryPanelRef}>
            <div className="panel panel-tight checkout-card">
              <div className="panel-head" style={{ marginBottom: 12 }}>
                <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <CreditCard size={16} strokeWidth={1.5} style={{ color: 'var(--text-2)' }} aria-hidden="true" />
                  Order summary
                </h3>
                {activeHold && (
                  <span className="status-text warn mono" data-testid="hold-timer">
                    <Clock size={14} strokeWidth={1.5} aria-hidden="true" />
                    Hold {formatCountdown(secondsLeft)}
                  </span>
                )}
              </div>

              {selectedEvent && (
                <div className="order-event-summary">
                  <div className="order-event-name">{selectedEvent.name}</div>
                  <div className="order-event-sub">
                    {formatDateShort(selectedEvent.startsAt)} · {selectedEvent.venue}
                  </div>
                </div>
              )}

              {!activeHold ? (
                <div className="stack" style={{ gap: 12 }}>
                  <p className="muted" style={{ margin: 0, lineHeight: 1.55 }}>
                    {isSoldOut
                      ? 'Every seat for this event is currently held or sold.'
                      : `Select an open seat to hold it while you complete checkout (${formatSeatCapRule(maxCap)}).`}
                  </p>
                  <div className="demo-disclosure compact" data-testid="demo-disclosure">
                    <ShieldCheck size={14} strokeWidth={1.5} style={{ flexShrink: 0, color: 'var(--accent)', marginTop: 1 }} aria-hidden="true" />
                    <span>Demo checkout — no real payment or charge.</span>
                  </div>
                </div>
              ) : (
                <div className="stack">
                  <div className="progress-track" aria-hidden="true">
                    <div
                      className={`progress-fill ${holdPct < 25 ? 'bad' : holdPct < 50 ? 'warn' : ''}`}
                      style={{ width: `${holdPct}%` }}
                    />
                  </div>

                  <div className="order-seat-row">
                    <div>
                      <div className="subtle">Selected seat</div>
                      <div className="mono" style={{ fontSize: 22, fontWeight: 600, color: 'var(--accent)' }}>
                        {activeHold.seatCode}
                      </div>
                      {heldSeatMeta && (
                        <div className="subtle">{toSentence(heldSeatMeta.section)}</div>
                      )}
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div className="subtle">Total (demo)</div>
                      <div className="mono" style={{ fontSize: 22, fontWeight: 500 }}>
                        {formatMoney(activeHold.priceCents, selectedEvent?.currency)}
                      </div>
                      <div className="subtle">1 of {maxCap} max/acct</div>
                    </div>
                  </div>

                  <div className="demo-disclosure compact" data-testid="demo-disclosure">
                    <ShieldCheck size={14} strokeWidth={1.5} style={{ flexShrink: 0, color: 'var(--accent)', marginTop: 1 }} aria-hidden="true" />
                    <span>Simulated payment only — no real charge is ever made.</span>
                  </div>

                  <div className="stack" style={{ gap: 8 }}>
                    {demoCheckoutEnabled ? (
                      <button
                        className="btn btn-primary"
                        style={{ minHeight: 44 }}
                        data-testid="demo-checkout-btn"
                        disabled={busy}
                        onClick={() => handleDemoCheckout(false)}
                      >
                        <ShieldCheck size={16} strokeWidth={1.5} aria-hidden="true" />
                        Confirm demo order {formatMoney(activeHold.priceCents, selectedEvent?.currency)} (no charge)
                      </button>
                    ) : (
                      <div className="notice warn" style={{ marginBottom: 0 }}>
                        Simulated checkout is disabled for this deployment; awaiting payment confirmation.
                      </div>
                    )}
                    <button
                      className="btn btn-sm btn-ghost"
                      data-testid="release-hold-btn"
                      disabled={busy}
                      onClick={handleRelease}
                    >
                      Release seat
                    </button>
                  </div>
                </div>
              )}

              <button
                className="btn btn-sm"
                style={{ width: '100%', marginTop: 12 }}
                onClick={() => onOpenTickets()}
              >
                <Ticket size={15} strokeWidth={1.5} aria-hidden="true" />
                View my tickets
              </button>
            </div>

            {/* Strictly admin-only local sandbox testing controls (hidden from attendees & public visitors) */}
            {isAdmin && chaosEnabled && (
              <>
                <button
                  type="button"
                  className="admin-debug-toggle"
                  data-testid="admin-debug-toggle"
                  onClick={() => setAdminDrawerOpen((o) => !o)}
                  aria-expanded={adminDrawerOpen}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <SlidersHorizontal size={14} strokeWidth={1.5} />
                    Admin testing tools
                  </span>
                  {adminDrawerOpen ? <ChevronUp size={14} strokeWidth={1.5} /> : <ChevronDown size={14} strokeWidth={1.5} />}
                </button>

                {adminDrawerOpen && (
                  <div className="panel panel-tight stack" style={{ gap: 12 }}>
                    <div className="field">
                      <label htmlFor="booking-strategy">Locking strategy</label>
                      <select
                        id="booking-strategy"
                        value={strategy}
                        onChange={(e) => setStrategy(e.target.value as HoldStrategy)}
                      >
                        <option value="POSTGRES_CONDITIONAL">PG conditional CTE</option>
                        <option value="POSTGRES_PESSIMISTIC">PG pessimistic lock</option>
                        <option value="REDIS_GATE_POSTGRES">Redis gate + PG</option>
                      </select>
                    </div>

                    <div className="row">
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ flex: 1 }}
                        disabled={busy || queueStatus?.status === 'WAITING'}
                        onClick={handleJoinQueue}
                      >
                        Test waiting room
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={onRefresh}
                      >
                        <RefreshCw size={13} strokeWidth={1.5} />
                        Sync
                      </button>
                    </div>

                    {activeHold && (
                      <>
                        <div className="code-block">
                          token: {activeHold.holdToken.slice(0, 22)}…
                          <br />
                          strategy: {activeHold.strategy}
                        </div>
                        {demoCheckoutEnabled && (
                          <div className="row">
                            <button
                              className="btn btn-warn btn-sm"
                              style={{ flex: 1 }}
                              disabled={busy}
                              onClick={() => handleDemoCheckout(true)}
                            >
                              Simulate decline
                            </button>
                            {faultControlsAllowed && (
                              <button
                                className="btn btn-danger btn-sm"
                                style={{ flex: 1 }}
                                disabled={busy}
                                onClick={handleFaultCrashWebhook}
                              >
                                Crash after commit
                              </button>
                            )}
                          </div>
                        )}
                        {faultControlsAllowed && lastIdemKey && (
                          <button
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => handleDemoCheckout(false, lastIdemKey)}
                          >
                            Retry same idempotency key
                          </button>
                        )}
                      </>
                    )}

                    <div>
                      <div className="subtle mono" style={{ marginBottom: 6 }}>
                        Recent seat stream ({sseState})
                      </div>
                      {liveFeed.length === 0 ? (
                        <div className="subtle">No updates yet</div>
                      ) : (
                        <div className="activity-feed">
                          {liveFeed.map((item) => (
                            <div className="activity-row" key={item.id}>
                              <span>{seatCodeById.get(item.seatId) ?? item.seatId.slice(0, 6)}</span>
                              <span
                                className={`status-text ${
                                  item.status === 'BOOKED' ? 'ok' : item.status === 'HELD' ? 'warn' : ''
                                }`}
                              >
                                {toSentence(item.status)}
                              </span>
                              <span className="subtle">{item.ts}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
          </aside>
        </div>
        )}
      </div>

      {/* Sticky mobile bottom booking step bar (<= 980px). Suppressed during confirmation so there is one clear CTA */}
      {!confirmedOrder && (
      <div
        className={`mobile-checkout-bar ${activeHold ? 'held' : ''}`}
        role="region"
        aria-label="Booking summary bar"
        data-testid="mobile-checkout-bar"
      >
        {activeHold ? (
          <>
            <div className="mobile-checkout-info">
              <div className="mobile-checkout-primary mono">
                {activeHold.seatCode} · {formatMoney(activeHold.priceCents, selectedEvent?.currency)}
              </div>
              <div className="mobile-checkout-sub mono" data-testid="mobile-hold-timer">
                <Clock size={12} strokeWidth={1.5} aria-hidden="true" />
                Hold {formatCountdown(secondsLeft)} · Demo
              </div>
            </div>
            <div className="mobile-checkout-actions">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={handleRelease}
                aria-label="Release seat"
              >
                Release
              </button>
              {demoCheckoutEnabled && (
                <button
                  type="button"
                  className="btn btn-primary"
                  data-testid="mobile-checkout-btn"
                  disabled={busy}
                  onClick={() => handleDemoCheckout(false)}
                >
                  Checkout
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="mobile-checkout-info">
              <div className="mobile-checkout-primary">
                {isSoldOut
                  ? 'Sold out'
                  : selectedEvent
                  ? selectedEvent.minPriceCents === 0
                    ? 'Free · Pick a seat'
                    : `From ${formatMoney(selectedEvent.minPriceCents, selectedEvent.currency)}`
                  : 'Select a seat'}
              </div>
              <div className="mobile-checkout-sub">
                {isSoldOut ? 'All seats taken' : `${openCount} open · 1 per checkout`}
              </div>
            </div>
            <div className="mobile-checkout-actions">
              {admissionEnforced && (queueStatus?.status !== 'ADMITTED' || admissionExpired) ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={busy || queueStatus?.status === 'WAITING'}
                  onClick={handleJoinQueue}
                >
                  {queueStatus?.status === 'WAITING' ? 'Waiting…' : 'Join queue'}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    summaryPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                >
                  Order info
                </button>
              )}
            </div>
          </>
        )}
      </div>
      )}
    </div>
  );
}
