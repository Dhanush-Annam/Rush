import { useState } from 'react';
import { api } from '../api';
import type {
  EventSummary,
  HoldStrategy,
  ScenarioType,
  SimulationResult,
} from '../types';

interface Props {
  events: EventSummary[];
  selectedEventId: string;
  onSelectEvent: (id: string) => void;
  onRefresh: () => void;
}

const SCENARIO_LABELS: Record<ScenarioType, string> = {
  STAMPEDE_ALL_SEATS: 'Stampede (All Seats Contention)',
  HOT_SEAT_CONTENTION: 'Hot Seat (Everyone Hits A1)',
  PAYMENT_FAILURES: 'Payment Failures (Release & Retry)',
  DUPLICATE_WEBHOOKS: 'Duplicate Webhooks (Idempotency)',
  CRASH_AFTER_COMMIT: 'Crash After DB Commit (Recovery)',
};

export function ChaosLabView({ events, selectedEventId, onSelectEvent, onRefresh }: Props) {
  const [scenario, setScenario] = useState<ScenarioType>('STAMPEDE_ALL_SEATS');
  const [strategy, setStrategy] = useState<HoldStrategy>('POSTGRES_CONDITIONAL');
  const [virtualUsers, setVirtualUsers] = useState(500);
  const [paymentFailurePercent, setPaymentFailurePercent] = useState(20);
  const [duplicateWebhookFactor, setDuplicateWebhookFactor] = useState(5);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [latest, setLatest] = useState<SimulationResult | null>(null);
  const [history, setHistory] = useState<SimulationResult[]>([]);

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
      setHistory((prev) => [res, ...prev].slice(0, 12));
      onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  async function handleReset() {
    setRunning(true);
    setError(null);
    try {
      await api.resetEvent(selectedEventId);
      onRefresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="panel">
        <div className="panel-header">
          <div>
            <h2>Engineering Chaos Lab</h2>
            <div className="panel-sub">
              Executes real Java 21 virtual-thread bursts directly against PostgreSQL, Redis, and the transactional outbox
            </div>
          </div>
          <span className="badge mono">BOUNDED · MAX 1000 VUs</span>
        </div>

        <div className="controls-bar" style={{ marginBottom: 0 }}>
          <div className="field">
            <label>Target Event</label>
            <select value={selectedEventId} onChange={(e) => onSelectEvent(e.target.value)}>
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>Scenario</label>
            <select value={scenario} onChange={(e) => setScenario(e.target.value as ScenarioType)}>
              {(Object.keys(SCENARIO_LABELS) as ScenarioType[]).map((key) => (
                <option key={key} value={key}>
                  {SCENARIO_LABELS[key]}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>Locking Strategy</label>
            <select value={strategy} onChange={(e) => setStrategy(e.target.value as HoldStrategy)}>
              <option value="POSTGRES_CONDITIONAL">POSTGRES_CONDITIONAL</option>
              <option value="POSTGRES_PESSIMISTIC">POSTGRES_PESSIMISTIC</option>
              <option value="REDIS_GATE_POSTGRES">REDIS_GATE_POSTGRES</option>
            </select>
          </div>

          <div className="field" style={{ width: 105 }}>
            <label>Virtual Users</label>
            <input
              type="number"
              min={1}
              max={1000}
              value={virtualUsers}
              onChange={(e) => setVirtualUsers(Number(e.target.value))}
              className="mono"
            />
          </div>

          {scenario === 'PAYMENT_FAILURES' && (
            <div className="field" style={{ width: 105 }}>
              <label>Fail %</label>
              <input
                type="number"
                min={0}
                max={100}
                value={paymentFailurePercent}
                onChange={(e) => setPaymentFailurePercent(Number(e.target.value))}
                className="mono"
              />
            </div>
          )}

          {scenario === 'DUPLICATE_WEBHOOKS' && (
            <div className="field" style={{ width: 115 }}>
              <label>Webhook Copies</label>
              <input
                type="number"
                min={1}
                max={10}
                value={duplicateWebhookFactor}
                onChange={(e) => setDuplicateWebhookFactor(Number(e.target.value))}
                className="mono"
              />
            </div>
          )}

          <button className="btn btn-primary" disabled={running} onClick={handleRun}>
            {running ? 'Running Burst...' : 'Run Scenario'}
          </button>
          <button className="btn" disabled={running} onClick={handleReset}>
            Reset Event
          </button>
        </div>

        {error && (
          <div className="status-banner err" style={{ marginTop: 12 }}>
            {error}
          </div>
        )}
      </div>

      {latest && (
        <div className="panel">
          <div className="panel-header">
            <div>
              <h2>Latest Run: {SCENARIO_LABELS[latest.scenario]}</h2>
              <div className="panel-sub mono">
                {latest.strategy} · {latest.virtualUsers} VUs · {latest.durationMs.toFixed(1)} ms
              </div>
            </div>
            <span className={`badge ${latest.oversoldSeats === 0 ? 'ok' : 'danger'}`}>
              {latest.oversoldSeats === 0 ? 'INVARIANT HELD · 0 OVERSOLD' : `${latest.oversoldSeats} OVERSOLD`}
            </span>
          </div>

          <div className="kpi-strip">
            <div className={`kpi ${latest.oversoldSeats === 0 ? 'ok' : 'danger'}`}>
              <div className="label">Oversold Seats</div>
              <div className="value">{latest.oversoldSeats}</div>
            </div>
            <div className="kpi accent">
              <div className="label">Requests / sec</div>
              <div className="value">{latest.requestsPerSecond.toFixed(0)}</div>
            </div>
            <div className="kpi">
              <div className="label">P50 / P95 / P99</div>
              <div className="value" style={{ fontSize: 15, lineHeight: '28px' }}>
                {latest.p50LatencyMs.toFixed(1)} / {latest.p95LatencyMs.toFixed(1)} / {latest.p99LatencyMs.toFixed(1)} ms
              </div>
            </div>
            <div className="kpi ok">
              <div className="label">Successful Holds</div>
              <div className="value">{latest.successfulHolds}</div>
            </div>
            <div className="kpi warn">
              <div className="label">Rejected Holds</div>
              <div className="value">{latest.rejectedHolds}</div>
            </div>
            <div className="kpi ok">
              <div className="label">Confirmed Bookings</div>
              <div className="value">{latest.confirmedBookings}</div>
            </div>
            <div className="kpi">
              <div className="label">Duplicate Replays</div>
              <div className="value">{latest.duplicateReplays}</div>
            </div>
            <div className="kpi">
              <div className="label">Crashes Recovered</div>
              <div className="value">{latest.simulatedCrashesRecovered}</div>
            </div>
            <div className="kpi accent">
              <div className="label">Tickets Issued</div>
              <div className="value">{latest.ticketsIssued}</div>
            </div>
          </div>

          <ul className="notes-list">
            {latest.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="panel">
        <div className="panel-header">
          <h2>Run Comparison History</h2>
          <span className="panel-sub">Tip: run the same scenario across all 3 locking strategies</span>
        </div>
        {history.length === 0 ? (
          <div className="panel-sub">No simulation runs recorded yet.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th>Strategy</th>
                  <th>VUs</th>
                  <th>RPS</th>
                  <th>P50 ms</th>
                  <th>P95 ms</th>
                  <th>P99 ms</th>
                  <th>Holds</th>
                  <th>Rejected</th>
                  <th>Replays</th>
                  <th>Tickets</th>
                  <th>Oversold</th>
                </tr>
              </thead>
              <tbody className="mono">
                {history.map((r) => (
                  <tr key={r.runId}>
                    <td>{r.scenario}</td>
                    <td>{r.strategy}</td>
                    <td>{r.virtualUsers}</td>
                    <td>{r.requestsPerSecond.toFixed(0)}</td>
                    <td>{r.p50LatencyMs.toFixed(1)}</td>
                    <td>{r.p95LatencyMs.toFixed(1)}</td>
                    <td>{r.p99LatencyMs.toFixed(1)}</td>
                    <td>{r.successfulHolds}</td>
                    <td>{r.rejectedHolds}</td>
                    <td>{r.duplicateReplays}</td>
                    <td>{r.ticketsIssued}</td>
                    <td>
                      <span className={`badge ${r.oversoldSeats === 0 ? 'ok' : 'danger'}`}>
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
    </div>
  );
}
