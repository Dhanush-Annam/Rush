import { useEffect, useState } from 'react';
import { Database, Play, RefreshCw, RotateCcw } from 'lucide-react';
import { api, formatMoney, formatTimeShort } from '../api';
import type {
  IdempotencyLedgerView,
  OutboxEventView,
  PaymentLedgerView,
  SystemHealthSnapshot,
} from '../types';

type SubTab = 'outbox' | 'payments' | 'idempotency';

export function OpsLedgerView() {
  const [subtab, setSubtab] = useState<SubTab>('outbox');
  const [outboxFilter, setOutboxFilter] = useState('ALL');
  const [health, setHealth] = useState<SystemHealthSnapshot | null>(null);
  const [outbox, setOutbox] = useState<OutboxEventView[]>([]);
  const [payments, setPayments] = useState<PaymentLedgerView[]>([]);
  const [idempotency, setIdempotency] = useState<IdempotencyLedgerView[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setBusy(true);
    try {
      const [h, ob, p, ik] = await Promise.all([
        api.systemHealth(),
        api.listOutbox(outboxFilter, 60),
        api.listPayments(undefined, 60),
        api.listIdempotency(60),
      ]);
      setHealth(h);
      setOutbox(ob);
      setPayments(p);
      setIdempotency(ik);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    refresh().catch(() => {});
  }, [outboxFilter]);

  async function handleDrain() {
    const res = await api.drainOutbox();
    setNotice(`Drained ${res.drained} pending outbox event(s).`);
    await refresh();
  }

  async function handleReplay(id: number) {
    const res = await api.replayOutbox(id);
    setNotice(`Replayed outbox event #${res.replayedId} (drained ${res.drained}).`);
    await refresh();
  }

  const poolPct = health ? Math.round((health.hikariActive / Math.max(1, health.hikariMax)) * 100) : 0;
  const heapPct = health ? Math.round((health.heapUsedMb / Math.max(1, health.heapMaxMb)) * 100) : 0;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Ops &amp; ledger inspector</h1>
          <p className="page-desc">
            Inspect live PostgreSQL transactional outbox rows, payment ledger states, idempotency fingerprints, and connection pool saturation
          </p>
        </div>
        <div className="header-actions">
          <button className="btn" onClick={handleDrain} disabled={busy}>
            <Play size={14} strokeWidth={1.6} />
            Drain outbox
          </button>
          <button className="btn" onClick={refresh} disabled={busy}>
            <RefreshCw size={14} strokeWidth={1.6} />
            Refresh
          </button>
        </div>
      </div>

      {notice && <div className="notice ok">{notice}</div>}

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
                style={{ width: `${poolPct}%` }}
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
                style={{ width: `${heapPct}%` }}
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

      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 4 }}>
        <div className="subtabs">
          <button className={`subtab ${subtab === 'outbox' ? 'active' : ''}`} onClick={() => setSubtab('outbox')}>
            Outbox events ({outbox.length})
          </button>
          <button className={`subtab ${subtab === 'payments' ? 'active' : ''}`} onClick={() => setSubtab('payments')}>
            Payments ledger ({payments.length})
          </button>
          <button className={`subtab ${subtab === 'idempotency' ? 'active' : ''}`} onClick={() => setSubtab('idempotency')}>
            Idempotency keys ({idempotency.length})
          </button>
        </div>

        {subtab === 'outbox' && (
          <select value={outboxFilter} onChange={(e) => setOutboxFilter(e.target.value)}>
            <option value="ALL">All statuses</option>
            <option value="PENDING">PENDING</option>
            <option value="PUBLISHED">PUBLISHED</option>
            <option value="FAILED">FAILED</option>
          </select>
        )}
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
                {outbox.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 24 }}>
                      <Database size={16} strokeWidth={1.5} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                      No outbox events match this filter
                    </td>
                  </tr>
                ) : (
                  outbox.map((ev) => (
                    <tr key={ev.id}>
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
                      <td>
                        {ev.status !== 'PUBLISHED' && (
                          <button className="btn btn-sm" onClick={() => handleReplay(ev.id)}>
                            <RotateCcw size={12} strokeWidth={1.6} />
                            Replay
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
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
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td>{p.providerPaymentId.slice(0, 18)}</td>
                    <td>{p.userId}</td>
                    <td>{p.seatCode}</td>
                    <td className="num">{formatMoney(p.amountCents)}</td>
                    <td>
                      <span className={`pill ${p.status === 'SUCCEEDED' ? 'ok' : p.status === 'REFUND_REQUIRED' ? 'warn' : 'bad'}`}>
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
                {idempotency.map((k) => (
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
      </div>
    </div>
  );
}
