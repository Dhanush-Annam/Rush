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
import { Download, Lock, Play, RotateCcw } from 'lucide-react';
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
  { id: 'PAYMENT_FAILURES', title: 'Payment failures', desc: 'Declines release holds cleanly' },
  { id: 'DUPLICATE_WEBHOOKS', title: 'Duplicate webhooks', desc: 'Concurrent identical payment callbacks' },
  { id: 'CRASH_AFTER_COMMIT', title: 'Crash after commit', desc: 'HTTP 500 after commit with replay' },
];

const SCENARIO_LABEL: Record<ScenarioType, string> = {
  STAMPEDE_ALL_SEATS: 'Stampede all seats',
  HOT_SEAT_CONTENTION: 'Hot seat contention',
  PAYMENT_FAILURES: 'Payment failures',
  DUPLICATE_WEBHOOKS: 'Duplicate webhooks',
  CRASH_AFTER_COMMIT: 'Crash after commit',
};

const STRATEGY_LABEL: Record<HoldStrategy, string> = {
  POSTGRES_CONDITIONAL: 'PG conditional CTE',
  POSTGRES_PESSIMISTIC: 'PG pessimistic lock',
  REDIS_GATE_POSTGRES: 'Redis gate + PG',
};

const STRATEGY_SHORT: Record<HoldStrategy, string> = {
  POSTGRES_CONDITIONAL: 'PG CTE',
  POSTGRES_PESSIMISTIC: 'PG lock',
  REDIS_GATE_POSTGRES: 'Redis + PG',
};

export function ChaosLabView({
  events,
  selectedEventId,
  onSelectEvent,
  user,
  chaosEnabled,
  onOpenAuth,
  onRefresh,
}: Props) {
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
        runId: r.runId,
        label: `${STRATEGY_SHORT[r.strategy]} #${i + 1}`,
        strategy: STRATEGY_LABEL[r.strategy],
        scenario: SCENARIO_LABEL[r.scenario],
        p50: r.p50LatencyMs,
        p95: r.p95LatencyMs,
        p99: r.p99LatencyMs,
        rps: Math.round(r.requestsPerSecond),
      }));
  }, [filteredHistory]);

  const rankedThroughput = useMemo(() => {
    const sorted = [...chartData].sort((a, b) => b.rps - a.rps).slice(0, 6);
    const maxRps = Math.max(1, sorted[0]?.rps ?? 1);
    return sorted.map((item, idx) => ({
      ...item,
      pct: Math.max(4, Math.round((item.rps / maxRps) * 100)),
      isLead: idx === 0,
    }));
  }, [chartData]);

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
        <Lock size={24} strokeWidth={1.5} style={{ color: 'var(--accent)', marginBottom: 16 }} />
        <h1 className="page-title" style={{ fontSize: 24, marginBottom: 8 }}>
          Chaos &amp; concurrency lab
        </h1>
        <p className="muted" style={{ margin: '0 auto 24px', maxWidth: 420, fontSize: 14, lineHeight: 1.6 }}>
          {user
            ? `Signed in as ${user.email} (${user.role}). Bounded virtual-thread stress tests and event resets require an ADMIN account.`
            : 'Bounded virtual-thread stress tests and event resets mutate live inventory and require an authenticated admin session with audit logging.'}
        </p>
        <button className="btn btn-primary" onClick={onOpenAuth}>
          <Lock size={16} strokeWidth={1.5} />
          {user ? 'Switch to organizer account' : 'Sign in as organizer'}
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
            Runs bounded Java 21 virtual-thread bursts against PostgreSQL, Redis, and the transactional outbox, with run history persisted in PostgreSQL.
          </p>
        </div>
        <div className="header-actions">
          <button className="btn" onClick={exportJson} disabled={history.length === 0}>
            <Download size={16} strokeWidth={1.5} />
            Export JSON
          </button>
          <button
            className="btn btn-danger"
            onClick={() => setConfirmResetOpen(true)}
            disabled={running || !selectedEventId || !chaosEnabled}
          >
            <RotateCcw size={16} strokeWidth={1.5} />
            Reset event
          </button>
          <button
            className="btn btn-primary"
            onClick={handleRun}
            disabled={running || !selectedEventId || !chaosEnabled}
          >
            <Play size={16} strokeWidth={1.5} />
            {running ? 'Running burst' : 'Run scenario'}
          </button>
        </div>
      </div>

      {!chaosEnabled && (
        <div className="notice warn" role="status">
          <span>
            Chaos simulations and event resets are disabled by server configuration (
            <span className="mono">rush.chaos.enabled=false</span>). Persisted run history remains readable below.
          </span>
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
              <option value="POSTGRES_CONDITIONAL">PG conditional CTE</option>
              <option value="POSTGRES_PESSIMISTIC">PG pessimistic lock (FOR UPDATE)</option>
              <option value="REDIS_GATE_POSTGRES">Redis gate + PG</option>
            </select>
          </div>

          <div className="field" style={{ width: 120 }}>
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
            <div className="field" style={{ width: 112 }}>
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
            <div className="field" style={{ width: 128 }}>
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

        {error && (
          <div className="notice bad" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>
            {error}
          </div>
        )}
      </div>

      {latest && (
        <>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
            <span className="muted">
              Latest run: <strong style={{ color: 'var(--text-1)', fontWeight: 500 }}>{eventNameById.get(latest.eventId) ?? 'Event'}</strong> ·{' '}
              {SCENARIO_LABEL[latest.scenario]} · {STRATEGY_LABEL[latest.strategy]} ({latest.virtualUsers} VUs)
            </span>
            <span className={`status-text ${latest.oversoldSeats === 0 ? 'ok' : 'bad'}`}>
              <span className={`dot ${latest.oversoldSeats === 0 ? 'ok' : 'bad'}`} />
              {latest.oversoldSeats === 0 ? '0 oversold' : `${latest.oversoldSeats} oversold`}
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
              <span className="stat-value">
                {latest.p95LatencyMs.toFixed(1)}
                <span className="subtle"> ms</span>
              </span>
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
              <span className="stat-value">{latest.ticketsIssued}</span>
              <span className="stat-sub">{latest.confirmedBookings} confirmed</span>
            </div>
          </div>
        </>
      )}

      <div className="filter-bar" style={{ marginBottom: 12 }}>
        <div
          className="filter-pills"
          role="group"
          aria-label="Filter simulation chart and history by scenario"
        >
          {(['ALL', 'STAMPEDE_ALL_SEATS', 'HOT_SEAT_CONTENTION', 'PAYMENT_FAILURES', 'DUPLICATE_WEBHOOKS', 'CRASH_AFTER_COMMIT'] as const).map((f) => (
            <button
              key={f}
              type="button"
              className={`filter-pill ${chartScenarioFilter === f ? 'active' : ''}`}
              aria-pressed={chartScenarioFilter === f}
              onClick={() => setChartScenarioFilter(f)}
            >
              {f === 'ALL' ? 'All scenarios' : SCENARIO_LABEL[f]}
            </button>
          ))}
        </div>
        <span className="subtle mono">
          {filteredHistory.length} {filteredHistory.length === 1 ? 'run' : 'runs'}
        </span>
      </div>

      {chartData.length > 0 && (
        <div className="charts-asymmetric">
          <div className="panel">
            <div className="panel-head">
              <h2>Latency comparison (ms)</h2>
              <span className="subtle mono">Last {chartData.length} runs</span>
            </div>
            <div style={{ width: '100%', height: 300 }}>
              <ResponsiveContainer>
                <BarChart data={chartData} barGap={4}>
                  <CartesianGrid stroke="rgba(244,244,246,0.06)" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fill: '#8c8e97', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={{ stroke: 'rgba(244,244,246,0.08)' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: '#8c8e97', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={false}
                    tickLine={false}
                    width={48}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(244,244,246,0.04)' }}
                    contentStyle={{
                      background: '#19191c',
                      border: '1px solid rgba(244,244,246,0.14)',
                      borderRadius: 8,
                      fontSize: 12,
                      color: '#ededf0',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12, color: '#b0b1b8' }} />
                  <Bar dataKey="p50" name="P50" fill="#555863" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="p95" name="P95" fill="#e8ac3c" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="p99" name="P99" fill="#9c6662" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h2>Strategy throughput</h2>
              <span className="subtle">Req/s ranked</span>
            </div>
            <div className="throughput-list">
              {rankedThroughput.map((item) => (
                <div className="throughput-item" key={item.runId}>
                  <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                    <span style={{ fontSize: 13, color: item.isLead ? 'var(--text-1)' : 'var(--text-2)' }}>
                      {item.label}
                    </span>
                    <span
                      className="mono"
                      style={{
                        fontSize: 13,
                        fontWeight: item.isLead ? 500 : 400,
                        color: item.isLead ? 'var(--accent)' : 'var(--text-2)',
                      }}
                    >
                      {item.rps.toLocaleString()}
                    </span>
                  </div>
                  <div className="progress-track">
                    <div
                      className={`progress-fill ${item.isLead ? 'accent' : 'neutral'}`}
                      style={{ width: `${item.pct}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-head">
          <h2>Persisted run history</h2>
          <span className="subtle mono">
            {chartScenarioFilter === 'ALL'
              ? `${history.length} saved in PostgreSQL${history.length >= 30 ? ' (latest 30)' : ''}`
              : `${filteredHistory.length} of ${history.length} shown`}
          </span>
        </div>
        {history.length === 0 ? (
          <div className="muted">No persisted runs yet. Run a scenario above to generate telemetry</div>
        ) : filteredHistory.length === 0 ? (
          <div className="muted">No persisted runs match this scenario filter</div>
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
                  <th className="num">Oversold</th>
                </tr>
              </thead>
              <tbody>
                {filteredHistory.map((r) => (
                  <tr key={r.runId}>
                    <td title={r.scenario}>{SCENARIO_LABEL[r.scenario]}</td>
                    <td title={r.strategy}>{STRATEGY_LABEL[r.strategy]}</td>
                    <td className="num mono">{r.virtualUsers}</td>
                    <td className="num mono">{Math.round(r.requestsPerSecond).toLocaleString()}</td>
                    <td className="num mono">{r.p50LatencyMs.toFixed(1)}</td>
                    <td className="num mono">{r.p95LatencyMs.toFixed(1)}</td>
                    <td className="num mono">{r.p99LatencyMs.toFixed(1)}</td>
                    <td className="num mono">{r.successfulHolds}</td>
                    <td className="num mono">{r.duplicateReplays}</td>
                    <td className="num mono">{r.ticketsIssued}</td>
                    <td className="num">
                      <span className={`status-text mono ${r.oversoldSeats === 0 ? 'ok' : 'bad'}`}>
                        <span className={`dot ${r.oversoldSeats === 0 ? 'ok' : 'bad'}`} />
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
          description={`This permanently deletes all reservations, payments, tickets, outbox events, and waiting-room entries for "${selectedEventName}". This action is audit-logged and cannot be undone.`}
          confirmLabel="Reset event"
          danger
          onConfirm={handleResetConfirmed}
          onCancel={() => setConfirmResetOpen(false)}
        />
      )}
    </div>
  );
}
