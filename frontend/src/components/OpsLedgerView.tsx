import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Database, Lock, Play, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { ApiError, api, formatMoney, formatTimeShort } from '../api';
import type {
  AuditLogView,
  IdempotencyLedgerView,
  OutboxEventView,
  PaymentLedgerView,
  ReservationLedgerView,
  SystemHealthSnapshot,
  UserView,
} from '../types';

type SubTab = 'outbox' | 'reservations' | 'payments' | 'idempotency' | 'audit';
const PAGE_SIZE = 12;

interface Props {
  user: UserView | null;
  onOpenAuth: () => void;
}

function toSentence(raw: string): string {
  const s = raw.replace(/_/g, ' ').toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const STRATEGY_LABEL: Record<string, string> = {
  POSTGRES_CONDITIONAL: 'PG conditional CTE',
  POSTGRES_PESSIMISTIC: 'PG pessimistic lock',
  REDIS_GATE_POSTGRES: 'Redis gate + PG',
};

export function OpsLedgerView({ user, onOpenAuth }: Props) {
  const [subtab, setSubtab] = useState<SubTab>('outbox');
  const [outboxFilter, setOutboxFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [health, setHealth] = useState<SystemHealthSnapshot | null>(null);
  const [outbox, setOutbox] = useState<OutboxEventView[]>([]);
  const [reservations, setReservations] = useState<ReservationLedgerView[]>([]);
  const [payments, setPayments] = useState<PaymentLedgerView[]>([]);
  const [idempotency, setIdempotency] = useState<IdempotencyLedgerView[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogView[]>([]);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const isAdmin = user?.role === 'ADMIN';
  const outboxFilterRef = useRef(outboxFilter);
  outboxFilterRef.current = outboxFilter;

  const refreshAll = useCallback(async () => {
    if (!isAdmin) return;
    setBusy(true);
    try {
      const [h, ob, rs, p, ik, al] = await Promise.all([
        api.systemHealth(),
        api.listOutbox(outboxFilterRef.current, 120),
        api.listReservations('ALL', 120),
        api.listPayments(undefined, 120),
        api.listIdempotency(120),
        api.listAuditLogs(80),
      ]);
      setHealth(h);
      setOutbox(ob);
      setReservations(rs);
      setPayments(p);
      setIdempotency(ik);
      setAuditLogs(al);
    } catch (e) {
      setNotice({ kind: 'bad', text: e instanceof ApiError ? e.displayMessage : (e as Error).message });
    } finally {
      setBusy(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!isAdmin) return;
    api
      .listOutbox(outboxFilter, 120)
      .then(setOutbox)
      .catch((e) => setNotice({ kind: 'bad', text: e instanceof ApiError ? e.displayMessage : (e as Error).message }));
  }, [isAdmin, outboxFilter]);

  useEffect(() => {
    setPage(0);
    setExpandedId(null);
  }, [subtab, outboxFilter, search]);

  const q = search.trim().toLowerCase();

  const filteredOutbox = useMemo(
    () =>
      !q
        ? outbox
        : outbox.filter(
            (ev) =>
              ev.eventType.toLowerCase().includes(q) ||
              ev.aggregateId.toLowerCase().includes(q) ||
              String(ev.id).includes(q),
          ),
    [outbox, q],
  );

  const filteredPayments = useMemo(
    () =>
      !q
        ? payments
        : payments.filter(
            (p) =>
              p.providerPaymentId.toLowerCase().includes(q) ||
              p.userId.toLowerCase().includes(q) ||
              p.seatCode.toLowerCase().includes(q),
          ),
    [payments, q],
  );

  const filteredIdem = useMemo(
    () =>
      !q
        ? idempotency
        : idempotency.filter(
            (k) =>
              k.idempotencyKey.toLowerCase().includes(q) ||
              k.scope.toLowerCase().includes(q) ||
              k.requestHashPrefix.toLowerCase().includes(q),
          ),
    [idempotency, q],
  );

  const filteredReservations = useMemo(
    () =>
      !q
        ? reservations
        : reservations.filter(
            (r) =>
              r.seatCode.toLowerCase().includes(q) ||
              r.userId.toLowerCase().includes(q) ||
              r.status.toLowerCase().includes(q) ||
              r.strategy.toLowerCase().includes(q),
          ),
    [reservations, q],
  );

  const filteredAudit = useMemo(
    () =>
      !q
        ? auditLogs
        : auditLogs.filter(
            (a) =>
              a.action.toLowerCase().includes(q) ||
              a.actorEmail.toLowerCase().includes(q) ||
              (a.targetId ?? '').toLowerCase().includes(q),
          ),
    [auditLogs, q],
  );

  const activeTotal =
    subtab === 'outbox'
      ? filteredOutbox.length
      : subtab === 'reservations'
      ? filteredReservations.length
      : subtab === 'payments'
      ? filteredPayments.length
      : subtab === 'idempotency'
      ? filteredIdem.length
      : filteredAudit.length;
  const pageCount = Math.max(1, Math.ceil(activeTotal / PAGE_SIZE));
  const sliceStart = page * PAGE_SIZE;
  const pagedOutbox = filteredOutbox.slice(sliceStart, sliceStart + PAGE_SIZE);
  const pagedReservations = filteredReservations.slice(sliceStart, sliceStart + PAGE_SIZE);
  const pagedPayments = filteredPayments.slice(sliceStart, sliceStart + PAGE_SIZE);
  const pagedIdem = filteredIdem.slice(sliceStart, sliceStart + PAGE_SIZE);
  const pagedAudit = filteredAudit.slice(sliceStart, sliceStart + PAGE_SIZE);

  async function handleDrain() {
    setBusy(true);
    try {
      const res = await api.drainOutbox();
      setNotice({ kind: 'ok', text: `Drained ${res.drained} pending outbox event(s)` });
      await refreshAll();
    } catch (e) {
      setNotice({ kind: 'bad', text: e instanceof ApiError ? e.displayMessage : (e as Error).message });
      setBusy(false);
    }
  }

  async function handleReplay(id: number) {
    setBusy(true);
    try {
      const res = await api.replayOutbox(id);
      setNotice({ kind: 'ok', text: `Replayed outbox event #${res.replayedId} (drained ${res.drained})` });
      await refreshAll();
    } catch (e) {
      setNotice({ kind: 'bad', text: e instanceof ApiError ? e.displayMessage : (e as Error).message });
      setBusy(false);
    }
  }

  if (!isAdmin) {
    return (
      <div className="gate-card">
        <Lock size={24} strokeWidth={1.5} style={{ color: 'var(--accent)', marginBottom: 16 }} />
        <h1 className="page-title" style={{ fontSize: 24, marginBottom: 8 }}>
          Ops &amp; ledger inspector
        </h1>
        <p className="muted" style={{ margin: '0 auto 24px', maxWidth: 420, fontSize: 14, lineHeight: 1.6 }}>
          {user
            ? `Signed in as ${user.email} (${user.role}). Outbox replay controls, payment ledgers, idempotency fingerprints, and audit trails require an ADMIN account.`
            : 'Outbox replay controls, payment ledgers, idempotency fingerprints, and audit trails require an authenticated admin session.'}
        </p>
        <button className="btn btn-primary" onClick={onOpenAuth}>
          <Lock size={16} strokeWidth={1.5} />
          {user ? 'Switch to organizer account' : 'Sign in as organizer'}
        </button>
      </div>
    );
  }

  const poolPct = health ? Math.round((health.hikariActive / Math.max(1, health.hikariMax)) * 100) : 0;
  const heapPct = health ? Math.round((health.heapUsedMb / Math.max(1, health.heapMaxMb)) * 100) : 0;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Ops &amp; ledger inspector</h1>
          <p className="page-desc">
            Inspect transactional outbox rows, payment states, idempotency fingerprints, audit logs, and connection pool health
          </p>
        </div>
        <div className="header-actions">
          <button className="btn" onClick={handleDrain} disabled={busy}>
            <Play size={16} strokeWidth={1.5} />
            Drain outbox
          </button>
          <button className="btn" onClick={refreshAll} disabled={busy}>
            <RefreshCw size={16} strokeWidth={1.5} />
            Refresh
          </button>
        </div>
      </div>

      {notice && (
        <div className={`notice ${notice.kind}`} role="status">
          {notice.text}
        </div>
      )}

      {health && (
        <div className="stat-ribbon">
          <div className="stat-cell">
            <span className="stat-label">PostgreSQL</span>
            <span className="stat-value ok">{health.postgresVersion.split(' ')[0]}</span>
            <span className="stat-sub">Source of truth</span>
          </div>
          <div className="stat-cell">
            <span className="stat-label">Redis ping</span>
            <span className={`stat-value ${health.redisUp ? 'ok' : 'bad'}`}>
              {health.redisUp ? `${health.redisPingMs} ms` : 'Down'}
            </span>
            <span className="stat-sub">Queue &amp; rate limiter</span>
          </div>
          <div className="stat-cell">
            <span className="stat-label">HikariCP pool</span>
            <span className="stat-value">
              {health.hikariActive}
              <span className="subtle">/{health.hikariMax}</span>
            </span>
            <div className="progress-track" style={{ marginTop: 4 }}>
              <div
                className={`progress-fill ${poolPct > 80 ? 'bad' : poolPct > 50 ? 'warn' : ''}`}
                style={{ width: `${Math.max(poolPct, 4)}%` }}
              />
            </div>
          </div>
          <div className="stat-cell">
            <span className="stat-label">JVM heap</span>
            <span className="stat-value">
              {health.heapUsedMb}
              <span className="subtle"> / {health.heapMaxMb} MB</span>
            </span>
            <div className="progress-track" style={{ marginTop: 4 }}>
              <div
                className={`progress-fill ${heapPct > 80 ? 'bad' : heapPct > 60 ? 'warn' : ''}`}
                style={{ width: `${Math.max(heapPct, 4)}%` }}
              />
            </div>
          </div>
          <div className="stat-cell">
            <span className="stat-label">Outbox backlog</span>
            <span
              className={`stat-value ${
                health.failedOutbox > 0 ? 'bad' : health.pendingOutbox > 0 ? 'warn' : 'ok'
              }`}
            >
              {health.pendingOutbox}
            </span>
            <span className="stat-sub">{health.failedOutbox} failed</span>
          </div>
          <div className="stat-cell">
            <span className="stat-label">Runtime</span>
            <span className="stat-value accent">Java {health.javaVersion.split('.')[0]}</span>
            <span className="stat-sub">
              {health.virtualThreadsEnabled ? 'Virtual threads on' : 'Platform threads'}
            </span>
          </div>
        </div>
      )}

      <div className="filter-bar">
        <div className="subtabs" role="tablist" aria-label="Ledger tables" style={{ marginBottom: 0 }}>
          <button
            className={`subtab ${subtab === 'outbox' ? 'active' : ''}`}
            role="tab"
            aria-selected={subtab === 'outbox'}
            onClick={() => setSubtab('outbox')}
          >
            Outbox ({filteredOutbox.length})
          </button>
          <button
            className={`subtab ${subtab === 'reservations' ? 'active' : ''}`}
            role="tab"
            aria-selected={subtab === 'reservations'}
            onClick={() => setSubtab('reservations')}
          >
            Reservations ({filteredReservations.length})
          </button>
          <button
            className={`subtab ${subtab === 'payments' ? 'active' : ''}`}
            role="tab"
            aria-selected={subtab === 'payments'}
            onClick={() => setSubtab('payments')}
          >
            Payments ({filteredPayments.length})
          </button>
          <button
            className={`subtab ${subtab === 'idempotency' ? 'active' : ''}`}
            role="tab"
            aria-selected={subtab === 'idempotency'}
            onClick={() => setSubtab('idempotency')}
          >
            Idempotency ({filteredIdem.length})
          </button>
          <button
            className={`subtab ${subtab === 'audit' ? 'active' : ''}`}
            role="tab"
            aria-selected={subtab === 'audit'}
            onClick={() => setSubtab('audit')}
          >
            Audit log ({filteredAudit.length})
          </button>
        </div>

        <div className="row">
          <div style={{ position: 'relative', width: 224 }}>
            <Search
              size={16}
              strokeWidth={1.5}
              style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-3)' }}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter"
              aria-label="Filter ledger rows"
              style={{ width: '100%', paddingLeft: 36 }}
            />
          </div>
          {subtab === 'outbox' && (
            <select
              value={outboxFilter}
              onChange={(e) => setOutboxFilter(e.target.value)}
              aria-label="Filter outbox status"
            >
              <option value="ALL">All statuses</option>
              <option value="PENDING">Pending</option>
              <option value="PUBLISHED">Published</option>
              <option value="FAILED">Failed</option>
            </select>
          )}
        </div>
      </div>

      <div className="panel">
        {subtab === 'outbox' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Event type</th>
                  <th>Status</th>
                  <th className="num">Attempts</th>
                  <th>Aggregate</th>
                  <th>Published</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {pagedOutbox.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 24 }}>
                      <Database size={16} strokeWidth={1.5} style={{ verticalAlign: 'middle', marginRight: 8 }} />
                      No outbox events match this filter
                    </td>
                  </tr>
                ) : (
                  pagedOutbox.flatMap((ev) => {
                    const isOpen = expandedId === ev.id;
                    const dotTone = ev.status === 'PUBLISHED' ? 'ok' : ev.status === 'FAILED' ? 'bad' : 'warn';
                    const rows = [
                      <tr key={ev.id} onClick={() => setExpandedId(isOpen ? null : ev.id)} style={{ cursor: 'pointer' }}>
                        <td className="mono">#{ev.id}</td>
                        <td title={ev.eventType}>{toSentence(ev.eventType)}</td>
                        <td>
                          <span className={`status-text ${dotTone}`} title={ev.status}>
                            <span className={`dot ${dotTone}`} />
                            {toSentence(ev.status)}
                          </span>
                        </td>
                        <td className="num mono">
                          {ev.attempts}/{ev.maxAttempts}
                        </td>
                        <td className="mono">{ev.aggregateId.slice(0, 8)}</td>
                        <td className="mono">{formatTimeShort(ev.publishedAt)}</td>
                        <td onClick={(e) => e.stopPropagation()}>
                          {ev.status !== 'PUBLISHED' ? (
                            <button className="btn btn-sm" onClick={() => handleReplay(ev.id)} disabled={busy}>
                              <RotateCcw size={14} strokeWidth={1.5} />
                              Replay
                            </button>
                          ) : (
                            <button className="btn btn-sm" onClick={() => setExpandedId(isOpen ? null : ev.id)}>
                              {isOpen ? 'Hide' : 'Payload'}
                            </button>
                          )}
                        </td>
                      </tr>,
                    ];
                    if (isOpen) {
                      rows.push(
                        <tr key={`${ev.id}-payload`}>
                          <td colSpan={7} style={{ whiteSpace: 'normal', background: 'var(--bg)' }}>
                            <div className="code-block" style={{ whiteSpace: 'pre-wrap' }}>
                              {(() => {
                                try {
                                  return JSON.stringify(JSON.parse(ev.payload), null, 2);
                                } catch {
                                  return ev.payload;
                                }
                              })()}
                            </div>
                          </td>
                        </tr>,
                      );
                    }
                    return rows;
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {subtab === 'reservations' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Seat</th>
                  <th>User</th>
                  <th>Status</th>
                  <th>Strategy</th>
                  <th className="num">Price</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {pagedReservations.map((r) => {
                  const dotTone =
                    r.status === 'CONFIRMED'
                      ? 'ok'
                      : r.status === 'HELD' || r.status === 'REFUND_REQUIRED'
                      ? 'warn'
                      : 'bad';
                  return (
                    <tr key={r.id}>
                      <td className="mono">{r.id.slice(0, 8)}</td>
                      <td className="mono">{r.seatCode}</td>
                      <td className="mono">{r.userId}</td>
                      <td>
                        <span className={`status-text ${dotTone}`} title={r.status}>
                          <span className={`dot ${dotTone}`} />
                          {toSentence(r.status)}
                        </span>
                      </td>
                      <td title={r.strategy}>{STRATEGY_LABEL[r.strategy] ?? toSentence(r.strategy)}</td>
                      <td className="num mono">{formatMoney(r.priceCents)}</td>
                      <td className="mono">{formatTimeShort(r.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {subtab === 'payments' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Provider ref</th>
                  <th>User</th>
                  <th>Seat</th>
                  <th className="num">Amount</th>
                  <th>Status</th>
                  <th>Reason</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {pagedPayments.map((p) => {
                  const dotTone =
                    p.status === 'SUCCEEDED'
                      ? 'ok'
                      : p.status === 'REFUNDED'
                      ? 'accent'
                      : p.status === 'REFUND_REQUIRED'
                      ? 'warn'
                      : 'bad';
                  return (
                    <tr key={p.id}>
                      <td className="mono">{p.providerPaymentId.slice(0, 18)}</td>
                      <td className="mono">{p.userId}</td>
                      <td className="mono">{p.seatCode}</td>
                      <td className="num mono">{formatMoney(p.amountCents)}</td>
                      <td>
                        <span className={`status-text ${dotTone}`} title={p.status}>
                          <span className={`dot ${dotTone}`} />
                          {toSentence(p.status)}
                        </span>
                      </td>
                      <td className="muted">{p.failureReason ? toSentence(p.failureReason) : '—'}</td>
                      <td className="mono">{formatTimeShort(p.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {subtab === 'idempotency' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Scope</th>
                  <th>Key</th>
                  <th>SHA-256 prefix</th>
                  <th>Status</th>
                  <th className="num">HTTP</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody>
                {pagedIdem.map((k) => {
                  const dotTone = k.status === 'COMPLETED' ? 'ok' : 'warn';
                  return (
                    <tr key={`${k.scope}:${k.idempotencyKey}`}>
                      <td className="mono">{k.scope}</td>
                      <td className="mono">{k.idempotencyKey.slice(0, 26)}</td>
                      <td className="mono">{k.requestHashPrefix}</td>
                      <td>
                        <span className={`status-text ${dotTone}`} title={k.status}>
                          <span className={`dot ${dotTone}`} />
                          {toSentence(k.status)}
                        </span>
                      </td>
                      <td className="num mono">{k.responseStatus ?? '—'}</td>
                      <td className="mono">{formatTimeShort(k.createdAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {subtab === 'audit' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Details</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody>
                {pagedAudit.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 24 }}>
                      No privileged audit events recorded yet
                    </td>
                  </tr>
                ) : (
                  pagedAudit.map((a) => (
                    <tr key={a.id}>
                      <td className="mono">#{a.id}</td>
                      <td className="mono">{a.actorEmail}</td>
                      <td>
                        <span className="tag" title={a.action}>
                          {toSentence(a.action)}
                        </span>
                      </td>
                      <td className="mono">
                        {a.targetType}
                        {a.targetId ? `:${a.targetId.slice(0, 8)}` : ''}
                      </td>
                      <td style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {a.details}
                      </td>
                      <td className="mono">{formatTimeShort(a.createdAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        <div className="pagination-bar">
          <span className="mono">
            Showing {activeTotal === 0 ? 0 : sliceStart + 1}–{Math.min(sliceStart + PAGE_SIZE, activeTotal)} of{' '}
            {activeTotal}
            {(subtab === 'audit' ? auditLogs.length >= 80 : (
              subtab === 'outbox' ? outbox.length >= 120
              : subtab === 'reservations' ? reservations.length >= 120
              : subtab === 'payments' ? payments.length >= 120
              : idempotency.length >= 120
            )) ? ` (latest ${subtab === 'audit' ? 80 : 120} rows)` : ''}
          </span>
          <div className="row">
            <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              <ChevronLeft size={16} strokeWidth={1.5} />
              Prev
            </button>
            <span className="mono">
              {page + 1} / {pageCount}
            </span>
            <button className="btn btn-sm" disabled={page + 1 >= pageCount} onClick={() => setPage((p) => p + 1)}>
              Next
              <ChevronRight size={16} strokeWidth={1.5} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
