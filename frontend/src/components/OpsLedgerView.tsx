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

  // Refetch only the outbox table when switching its status filter.
  useEffect(() => {
    if (!isAdmin) return;
    api.listOutbox(outboxFilter, 120)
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
      setNotice({ kind: 'ok', text: `Drained ${res.drained} pending outbox event(s).` });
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
      setNotice({ kind: 'ok', text: `Replayed outbox event #${res.replayedId} (drained ${res.drained}).` });
      await refreshAll();
    } catch (e) {
      setNotice({ kind: 'bad', text: e instanceof ApiError ? e.displayMessage : (e as Error).message });
      setBusy(false);
    }
  }

  if (!isAdmin) {
    return (
      <div>
        <div className="page-header">
          <div>
            <h1 className="page-title">Ops &amp; ledger inspector</h1>
            <p className="page-desc">
              Protected operational console for outbox events, payment states, idempotency keys, and audit logs
            </p>
          </div>
        </div>
        <div className="panel" style={{ textAlign: 'center', padding: '48px 24px' }}>
          <Lock size={28} strokeWidth={1.5} style={{ color: 'var(--accent)', marginBottom: 10 }} />
          <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 6 }}>
            Organizer (ADMIN) authentication required
          </div>
          <p className="muted" style={{ margin: '0 auto 18px', maxWidth: 440 }}>
            Operational telemetry, ledgers, and outbox replay controls expose sensitive system metadata and require an ADMIN session token.
          </p>
          <button className="btn btn-primary" onClick={onOpenAuth}>
            <Lock size={14} strokeWidth={1.6} />
            Sign in as organizer
          </button>
        </div>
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
            <Play size={14} strokeWidth={1.6} />
            Drain outbox
          </button>
          <button className="btn" onClick={refreshAll} disabled={busy}>
            <RefreshCw size={14} strokeWidth={1.6} />
            Refresh
          </button>
        </div>
      </div>

      {notice && <div className={`notice ${notice.kind}`} role="status">{notice.text}</div>}

      {health && (
        <div className="kpi-grid">
          <div className="kpi">
            <div className="kpi-label">PostgreSQL</div>
            <div className="kpi-value ok">{health.postgresVersion.split(' ')[0]}</div>
            <div className="kpi-sub">Source of truth</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Redis ping</div>
            <div className={`kpi-value ${health.redisUp ? 'ok' : 'bad'}`}>
              {health.redisUp ? `${health.redisPingMs} ms` : 'DOWN'}
            </div>
            <div className="kpi-sub">Queue &amp; rate limiter</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">HikariCP pool</div>
            <div className="kpi-value">
              {health.hikariActive}<span className="subtle">/{health.hikariMax}</span>
            </div>
            <div className="progress-track" style={{ marginTop: 6 }}>
              <div
                className={`progress-fill ${poolPct > 80 ? 'bad' : poolPct > 50 ? 'warn' : ''}`}
                style={{ width: `${Math.max(poolPct, 4)}%` }}
              />
            </div>
          </div>
          <div className="kpi">
            <div className="kpi-label">JVM heap</div>
            <div className="kpi-value">
              {health.heapUsedMb}<span className="subtle"> / {health.heapMaxMb} MB</span>
            </div>
            <div className="progress-track" style={{ marginTop: 6 }}>
              <div
                className={`progress-fill ${heapPct > 80 ? 'bad' : heapPct > 60 ? 'warn' : ''}`}
                style={{ width: `${Math.max(heapPct, 4)}%` }}
              />
            </div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Outbox backlog</div>
            <div className={`kpi-value ${health.failedOutbox > 0 ? 'bad' : health.pendingOutbox > 0 ? 'warn' : 'ok'}`}>
              {health.pendingOutbox}
            </div>
            <div className="kpi-sub">{health.failedOutbox} failed</div>
          </div>
          <div className="kpi">
            <div className="kpi-label">Runtime</div>
            <div className="kpi-value accent">Java {health.javaVersion.split('.')[0]}</div>
            <div className="kpi-sub">Virtual threads on</div>
          </div>
        </div>
      )}

      <div className="filter-bar">
        <div className="subtabs" style={{ marginBottom: 0 }}>
          <button className={`subtab ${subtab === 'outbox' ? 'active' : ''}`} onClick={() => setSubtab('outbox')}>
            Outbox ({filteredOutbox.length})
          </button>
          <button className={`subtab ${subtab === 'reservations' ? 'active' : ''}`} onClick={() => setSubtab('reservations')}>
            Reservations ({filteredReservations.length})
          </button>
          <button className={`subtab ${subtab === 'payments' ? 'active' : ''}`} onClick={() => setSubtab('payments')}>
            Payments ({filteredPayments.length})
          </button>
          <button className={`subtab ${subtab === 'idempotency' ? 'active' : ''}`} onClick={() => setSubtab('idempotency')}>
            Idempotency ({filteredIdem.length})
          </button>
          <button className={`subtab ${subtab === 'audit' ? 'active' : ''}`} onClick={() => setSubtab('audit')}>
            Audit log ({filteredAudit.length})
          </button>
        </div>

        <div className="row">
          <div style={{ position: 'relative', width: 230 }}>
            <Search
              size={14}
              strokeWidth={1.5}
              style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-3)' }}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter rows..."
              aria-label="Filter ledger rows"
              style={{ width: '100%', paddingLeft: 32 }}
            />
          </div>
          {subtab === 'outbox' && (
            <select value={outboxFilter} onChange={(e) => setOutboxFilter(e.target.value)} aria-label="Filter outbox status">
              <option value="ALL">All statuses</option>
              <option value="PENDING">PENDING</option>
              <option value="PUBLISHED">PUBLISHED</option>
              <option value="FAILED">FAILED</option>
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
              <tbody className="mono">
                {pagedOutbox.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 24 }}>
                      <Database size={16} strokeWidth={1.5} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                      No outbox events match this filter
                    </td>
                  </tr>
                ) : (
                  pagedOutbox.flatMap((ev) => {
                    const isOpen = expandedId === ev.id;
                    const rows = [
                      <tr key={ev.id} onClick={() => setExpandedId(isOpen ? null : ev.id)} style={{ cursor: 'pointer' }}>
                        <td>#{ev.id}</td>
                        <td>{ev.eventType}</td>
                        <td>
                          <span className={`pill ${ev.status === 'PUBLISHED' ? 'ok' : ev.status === 'FAILED' ? 'bad' : 'warn'}`}>
                            {ev.status}
                          </span>
                        </td>
                        <td className="num">{ev.attempts}/{ev.maxAttempts}</td>
                        <td>{ev.aggregateId.slice(0, 8)}</td>
                        <td>{formatTimeShort(ev.publishedAt)}</td>
                        <td onClick={(e) => e.stopPropagation()}>
                          {ev.status !== 'PUBLISHED' ? (
                            <button className="btn btn-sm" onClick={() => handleReplay(ev.id)} disabled={busy}>
                              <RotateCcw size={12} strokeWidth={1.6} />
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
              <tbody className="mono">
                {pagedReservations.map((r) => (
                  <tr key={r.id}>
                    <td>{r.id.slice(0, 8)}</td>
                    <td>{r.seatCode}</td>
                    <td>{r.userId}</td>
                    <td>
                      <span
                        className={`pill ${
                          r.status === 'CONFIRMED'
                            ? 'ok'
                            : r.status === 'HELD' || r.status === 'REFUND_REQUIRED'
                            ? 'warn'
                            : 'bad'
                        }`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td>{r.strategy}</td>
                    <td className="num">{formatMoney(r.priceCents)}</td>
                    <td>{formatTimeShort(r.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {subtab === 'payments' && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Provider Ref</th>
                  <th>User</th>
                  <th>Seat</th>
                  <th className="num">Amount</th>
                  <th>Status</th>
                  <th>Reason</th>
                  <th>Time</th>
                </tr>
              </thead>
              <tbody className="mono">
                {pagedPayments.map((p) => (
                  <tr key={p.id}>
                    <td>{p.providerPaymentId.slice(0, 18)}</td>
                    <td>{p.userId}</td>
                    <td>{p.seatCode}</td>
                    <td className="num">{formatMoney(p.amountCents)}</td>
                    <td>
                      <span
                        className={`pill ${
                          p.status === 'SUCCEEDED'
                            ? 'ok'
                            : p.status === 'REFUNDED'
                            ? 'accent'
                            : p.status === 'REFUND_REQUIRED'
                            ? 'warn'
                            : 'bad'
                        }`}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td>{p.failureReason ?? '—'}</td>
                    <td>{formatTimeShort(p.createdAt)}</td>
                  </tr>
                ))}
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
                  <th>SHA-256 Prefix</th>
                  <th>Status</th>
                  <th className="num">HTTP</th>
                  <th>Created</th>
                </tr>
              </thead>
              <tbody className="mono">
                {pagedIdem.map((k) => (
                  <tr key={`${k.scope}:${k.idempotencyKey}`}>
                    <td>{k.scope}</td>
                    <td>{k.idempotencyKey.slice(0, 26)}</td>
                    <td>{k.requestHashPrefix}...</td>
                    <td>
                      <span className={`pill ${k.status === 'COMPLETED' ? 'ok' : 'warn'}`}>
                        {k.status}
                      </span>
                    </td>
                    <td className="num">{k.responseStatus ?? '—'}</td>
                    <td>{formatTimeShort(k.createdAt)}</td>
                  </tr>
                ))}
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
              <tbody className="mono">
                {pagedAudit.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 24 }}>
                      No privileged audit events recorded yet
                    </td>
                  </tr>
                ) : (
                  pagedAudit.map((a) => (
                    <tr key={a.id}>
                      <td>#{a.id}</td>
                      <td>{a.actorEmail}</td>
                      <td>
                        <span className="pill accent">{a.action}</span>
                      </td>
                      <td>
                        {a.targetType}
                        {a.targetId ? `:${a.targetId.slice(0, 8)}` : ''}
                      </td>
                      <td style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {a.details}
                      </td>
                      <td>{formatTimeShort(a.createdAt)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        <div className="pagination-bar">
          <span className="mono">
            Showing {activeTotal === 0 ? 0 : sliceStart + 1}–{Math.min(sliceStart + PAGE_SIZE, activeTotal)} of {activeTotal}
          </span>
          <div className="row">
            <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              <ChevronLeft size={14} strokeWidth={1.6} />
              Prev
            </button>
            <span className="mono">
              {page + 1} / {pageCount}
            </span>
            <button className="btn btn-sm" disabled={page + 1 >= pageCount} onClick={() => setPage((p) => p + 1)}>
              Next
              <ChevronRight size={14} strokeWidth={1.6} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
