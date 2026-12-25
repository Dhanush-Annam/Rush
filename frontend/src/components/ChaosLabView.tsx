import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, Lock, Play, RotateCcw, ShieldCheck } from 'lucide-react';
import { ApiError, api } from '../api';
import type { EventSummary, HoldStrategy, ScenarioType, SimulationResult, UserView } from '../types';
import { ConfirmModal } from './ConfirmModal';

interface Props {
  events: EventSummary[];
  selectedEventId: string;
  onSelectEvent: (id: string) => void;
  user: UserView | null;
  chaosEnabled: boolean;
  onOpenAuth: () => void;
  onRefresh: () => void;
}

const SCENARIOS: { id: ScenarioType; title: string; desc: string }[] = [
  { id: 'STAMPEDE_ALL_SEATS', title: 'Stampede burst', desc: 'Virtual users compete across all seats' },
  { id: 'HOT_SEAT_CONTENTION', title: 'Hot seat A1', desc: 'All virtual users hit the same seat' },
  { id: 'PAYMENT_FAILURES', title: 'Payment failures', desc: 'Configurable declines release holds cleanly' },
  { id: 'DUPLICATE_WEBHOOKS', title: 'Duplicate webhooks', desc: 'Concurrent identical payment callbacks' },
  { id: 'CRASH_AFTER_COMMIT', title: 'Post-commit crash', desc: 'HTTP 500 after DB commit + idempotent replay' },
];

const STRATEGY_SHORT: Record<HoldStrategy, string> = {
  POSTGRES_CONDITIONAL: 'PG CTE',
  POSTGRES_PESSIMISTIC: 'PG Lock',
  REDIS_GATE_POSTGRES: 'Redis+PG',
};

export function ChaosLabView({ events, selectedEventId, onSelectEvent, user, chaosEnabled, onOpenAuth, onRefresh }: Props) {
  const [scenario, setScenario] = useState<ScenarioType>('STAMPEDE_ALL_SEATS');
  const [strategy, setStrategy] = useState<HoldStrategy>('REDIS_GATE_POSTGRES');
  const [virtualUsers, setVirtualUsers] = useState(500);
  const [paymentFailurePercent, setPaymentFailurePercent] = useState(20);
  const [duplicateWebhookFactor, setDuplicateWebhookFactor] = useState(5);
  const [running, setRunning] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [latest, setLatest] = useState<SimulationResult | null>(null);
  const [history, setHistory] = useState<SimulationResult[]>([]);
  const [chartScenarioFilter, setChartScenarioFilter] = useState<string>('ALL');

  const isAdmin = user?.role === 'ADMIN';

  const loadHistory = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const list = await api.listSimulationHistory(30);
      setHistory(list);
      setLatest((prev) => prev ?? list[0] ?? null);
    } catch (e) {
      setError(e instanceof ApiError ? e.displayMessage : (e as Error).message);
    }
  }, [isAdmin]);

  const eventNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const e of events) m.set(e.id, e.name);
    return m;
  }, [events]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const filteredHistory = useMemo(
    () =>
      chartScenarioFilter === 'ALL'
        ? history
        : history.filter((r) => r.scenario === chartScenarioFilter),
    [history, chartScenarioFilter],
  );

  const chartData = useMemo(() => {
    return filteredHistory
      .slice(0, 8)
      .reverse()
      .map((r, i) => ({
        label: `${STRATEGY_SHORT[r.strategy]} #${i + 1}`,
        p50: r.p50LatencyMs,
        p95: r.p95LatencyMs,
        p99: r.p99LatencyMs,
        rps: Math.round(r.requestsPerSecond),
      }));
  }, [filteredHistory]);

  async function handleRun() {
    setRunning(true);
    setError(null);
    try {
      const res = await api.runSimulation({
        eventId: selectedEventId,
        scenario,
        strategy,
        virtualUsers,
        paymentFailurePercent: scenario === 'PAYMENT_FAILURES' ? paymentFailurePercent : 0,
        duplicateWebhookFactor: scenario === 'DUPLICATE_WEBHOOKS' ? duplicateWebhookFactor : 1,
        resetBeforeRun: true,
      });
      setLatest(res);
      await loadHistory();
      onRefresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.displayMessage : (e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  async function handleResetConfirmed() {
    setConfirmResetOpen(false);
    setRunning(true);
    setError(null);
    try {
      await api.resetEvent(selectedEventId);
      onRefresh();
    } catch (e) {
      setError(e instanceof ApiError ? e.displayMessage : (e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify(history, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rush-simulation-history.json';
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!isAdmin) {
    return (
      <div className="gate-card">
        <Lock size={28} strokeWidth={1.5} style={{ color: 'var(--accent)', marginBottom: 14 }} />
        <h1 className="page-title" style={{ fontSize: 24, marginBottom: 8 }}>
          Chaos &amp; concurrency lab
        </h1>
        <p className="muted" style={{ margin: '0 auto 22px', maxWidth: 420, fontSize: 13.5, lineHeight: 1.6 }}>
          Bounded virtual-thread stress tests and event resets mutate live inventory and are restricted to authenticated <span className="mono">ADMIN</span> sessions with audit logging.
        </p>
        <button className="btn btn-primary" onClick={onOpenAuth}>
          <Lock size={14} strokeWidth={1.7} />
          Sign in as organizer
        </button>
      </div>
    );
  }

  const selectedEventName = eventNameById.get(selectedEventId) ?? 'selected event';

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Chaos &amp; concurrency lab</h1>
          <p className="page-desc">
            Executes bounded Java 21 virtual-thread bursts directly against PostgreSQL, Redis, and the transactional outbox. History persists in Postgres.
          </p>
        </div>
        <div className="header-actions">
          <button className="btn" onClick={exportJson} disabled={history.length === 0}>
            <Download size={14} strokeWidth={1.6} />
            Export JSON
          </button>
          <button className="btn btn-danger" onClick={() => setConfirmResetOpen(true)} disabled={running || !selectedEventId || !chaosEnabled}>
            <RotateCcw size={14} strokeWidth={1.6} />
            Reset event
          </button>
          <button className="btn btn-primary" onClick={handleRun} disabled={running || !selectedEventId || !chaosEnabled}>
            <Play size={14} strokeWidth={1.8} />
            {running ? 'Running burst...' : 'Run scenario'}
          </button>
        </div>
      </div>

      {!chaosEnabled && (
        <div className="notice warn" role="status">
          Chaos simulations and event resets are disabled by server configuration (<span className="mono">rush.chaos.enabled=false</span>). Persisted run history remains readable below.
        </div>
      )}

      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="scenario-grid">
          {SCENARIOS.map((s) => (
            <button
              key={s.id}
              className={`scenario-card ${scenario === s.id ? 'active' : ''}`}
              onClick={() => setScenario(s.id)}
            >
              <div className="scenario-card-title">{s.title}</div>
              <div className="scenario-card-desc">{s.desc}</div>
            </button>
          ))}
        </div>

        <div className="row" style={{ gap: 12 }}>
          <div className="field">
            <label htmlFor="chaos-event">Event</label>
            <select id="chaos-event" value={selectedEventId} onChange={(e) => onSelectEvent(e.target.value)}>
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="chaos-strategy">Locking strategy</label>
            <select id="chaos-strategy" value={strategy} onChange={(e) => setStrategy(e.target.value as HoldStrategy)}>
              <option value="POSTGRES_CONDITIONAL">POSTGRES_CONDITIONAL (CTE)</option>
              <option value="POSTGRES_PESSIMISTIC">POSTGRES_PESSIMISTIC (FOR UPDATE)</option>
              <option value="REDIS_GATE_POSTGRES">REDIS_GATE_POSTGRES (Fast-fail gate)</option>
            </select>
          </div>

          <div className="field" style={{ width: 115 }}>
            <label htmlFor="chaos-vus">Virtual users</label>
            <input
              id="chaos-vus"
              type="number"
              className="mono"
              min={1}
              max={1000}
              value={virtualUsers}
              onChange={(e) => setVirtualUsers(Number(e.target.value))}
            />
          </div>

          {scenario === 'PAYMENT_FAILURES' && (
            <div className="field" style={{ width: 110 }}>
              <label htmlFor="chaos-fail">Failure %</label>
              <input
                id="chaos-fail"
                type="number"
                className="mono"
                min={0}
                max={100}
                value={paymentFailurePercent}
                onChange={(e) => setPaymentFailurePercent(Number(e.target.value))}
              />
            </div>
          )}

          {scenario === 'DUPLICATE_WEBHOOKS' && (
            <div className="field" style={{ width: 125 }}>
              <label htmlFor="chaos-dup">Webhook copies</label>
              <input
                id="chaos-dup"
                type="number"
                className="mono"
                min={1}
                max={10}
                value={duplicateWebhookFactor}
                onChange={(e) => setDuplicateWebhookFactor(Number(e.target.value))}
              />
            </div>
          )}
        </div>

        {error && <div className="notice bad" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>{error}</div>}
      </div>

      {latest && (
        <>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
            <span className="muted">
              Latest run: <strong style={{ color: 'var(--text-1)' }}>{eventNameById.get(latest.eventId) ?? 'Event'}</strong> ·{' '}
              <span className="mono">{latest.scenario}</span> · <span className="mono">{STRATEGY_SHORT[latest.strategy]}</span> ({latest.virtualUsers} VUs)
            </span>
            <span className={`pill ${latest.oversoldSeats === 0 ? 'ok' : 'bad'}`}>
              {latest.oversoldSeats === 0 ? 'Invariant held · 0 oversold' : `${latest.oversoldSeats} oversold`}
            </span>
          </div>
          <div className="stat-ribbon">
            <div className="stat-cell">
              <span className="stat-label">Oversold</span>
              <span className={`stat-value ${latest.oversoldSeats === 0 ? 'ok' : 'bad'}`}>
                {latest.oversoldSeats}
              </span>
              <span className="stat-sub">
                {latest.oversoldSeats === 0 ? '0 duplicates verified' : 'Invariant violated'}
              </span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">Throughput</span>
              <span className="stat-value accent">{Math.round(latest.requestsPerSecond).toLocaleString()}</span>
              <span className="stat-sub">requests / sec</span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">P95 latency</span>
              <span className="stat-value">{latest.p95LatencyMs.toFixed(1)}<span className="subtle"> ms</span></span>
              <span className="stat-sub mono">P99 {latest.p99LatencyMs.toFixed(1)} ms</span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">Successful holds</span>
              <span className="stat-value ok">{latest.successfulHolds}</span>
              <span className="stat-sub">{latest.rejectedHolds} rejected</span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">Idempotent replays</span>
              <span className="stat-value">{latest.duplicateReplays}</span>
              <span className="stat-sub">{latest.simulatedCrashesRecovered} crashes recovered</span>
            </div>
            <div className="stat-cell">
              <span className="stat-label">Tickets issued</span>
              <span className="stat-value accent">{latest.ticketsIssued}</span>
              <span className="stat-sub">{latest.confirmedBookings} confirmed</span>
            </div>
          </div>
        </>
      )}

      <div className="filter-bar" style={{ marginBottom: 12 }}>
        <div className="filter-pills">
          {(['ALL', 'STAMPEDE_ALL_SEATS', 'HOT_SEAT_CONTENTION', 'PAYMENT_FAILURES', 'DUPLICATE_WEBHOOKS', 'CRASH_AFTER_COMMIT'] as const).map((f) => (
            <button
              key={f}
              className={`filter-pill ${chartScenarioFilter === f ? 'active' : ''}`}
              onClick={() => setChartScenarioFilter(f)}
            >
              {f === 'ALL' ? 'All scenarios' : f.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase())}
            </button>
          ))}
        </div>
        <span className="subtle mono">{filteredHistory.length} matching runs</span>
      </div>

      {chartData.length > 0 && (
        <div className="charts-grid">
          <div className="panel">
            <div className="panel-head">
              <h2>Latency distribution (ms)</h2>
              <span className="subtle">Last {chartData.length} persisted runs</span>
            </div>
            <div style={{ width: '100%', height: 240 }}>
              <ResponsiveContainer>
                <BarChart data={chartData}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="label" tick={{ fill: '#8b949e', fontSize: 11 }} />
                  <YAxis tick={{ fill: '#8b949e', fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{
                      background: '#181c25',
                      border: '1px solid rgba(255,255,255,0.14)',
                      borderRadius: 6,
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="p50" name="P50" fill="#3fb96c" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="p95" name="P95" fill="#e5a93c" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="p99" name="P99" fill="#e05252" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>Throughput comparison (RPS)</h2>
              <span className="subtle">Higher is better</span>
            </div>
            <div style={{ width: '100%', height: 240 }}>
              <ResponsiveContainer>
                <BarChart data={chartData}>
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis dataKey="label" tick={{ fill: '#8b949e', fontSize: 11 }} />
                  <YAxis tick={{ fill: '#8b949e', fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{
                      background: '#181c25',
                      border: '1px solid rgba(255,255,255,0.14)',
                      borderRadius: 6,
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="rps" name="Req/s" fill="#e5a93c" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-head">
          <h2>Persisted run history</h2>
          <span className="pill ok">
            <ShieldCheck size={12} strokeWidth={1.6} />
            {history.length} saved in PostgreSQL
          </span>
        </div>
        {history.length === 0 ? (
          <div className="muted">No persisted runs yet. Click "Run scenario" above to generate real telemetry.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>Strategy</th>
                  <th className="num">VUs</th>
                  <th className="num">RPS</th>
                  <th className="num">P50 ms</th>
                  <th className="num">P95 ms</th>
                  <th className="num">P99 ms</th>
                  <th className="num">Holds</th>
                  <th className="num">Replays</th>
                  <th className="num">Tickets</th>
                  <th>Oversold</th>
                </tr>
              </thead>
              <tbody className="mono">
                {history.map((r) => (
                  <tr key={r.runId}>
                    <td>{r.scenario}</td>
                    <td>{STRATEGY_SHORT[r.strategy]}</td>
                    <td className="num">{r.virtualUsers}</td>
                    <td className="num">{Math.round(r.requestsPerSecond).toLocaleString()}</td>
                    <td className="num">{r.p50LatencyMs.toFixed(1)}</td>
                    <td className="num">{r.p95LatencyMs.toFixed(1)}</td>
                    <td className="num">{r.p99LatencyMs.toFixed(1)}</td>
                    <td className="num">{r.successfulHolds}</td>
                    <td className="num">{r.duplicateReplays}</td>
                    <td className="num">{r.ticketsIssued}</td>
                    <td>
                      <span className={`pill ${r.oversoldSeats === 0 ? 'ok' : 'bad'}`}>
                        {r.oversoldSeats}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {confirmResetOpen && (
        <ConfirmModal
          title="Reset event inventory?"
          description={`This will permanently delete all reservations, payments, tickets, outbox events, and waiting-room entries for "${selectedEventName}". This action is audit-logged and cannot be undone.`}
          confirmLabel="Reset event"
          danger
          onConfirm={handleResetConfirmed}
          onCancel={() => setConfirmResetOpen(false)}
        />
      )}
    </div>
  );
}
