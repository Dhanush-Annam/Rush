import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Database,
  FileCode2,
  Layers,
  Lock,
  Radio,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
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

interface Props {
  onBackToEvents: () => void;
  onOpenConsole: () => void;
}

/**
 * Verified sustained benchmark metrics (26 Dec 2026)
 * Source: loadtest/results/sustained-2026-12-26T07-05-47-403Z.json
 */
const SUSTAINED_MIXED_CHART = [
  {
    strategy: 'PG conditional',
    holdP95Ms: 64.0,
    confirmP95Ms: 65.91,
  },
  {
    strategy: 'PG pessimistic',
    holdP95Ms: 28.06,
    confirmP95Ms: 25.94,
  },
  {
    strategy: 'Redis gate + PG',
    holdP95Ms: 24.33,
    confirmP95Ms: 17.19,
  },
];

const SUSTAINED_HOT_PG_OFFLOAD = [
  {
    strategy: 'PG conditional',
    xactCommit: 321,
    holdP95Ms: 15.33,
    hikariMax: 8,
    redisCmds: 23061,
  },
  {
    strategy: 'PG pessimistic',
    xactCommit: 323,
    holdP95Ms: 17.4,
    hikariMax: 11,
    redisCmds: 23061,
  },
  {
    strategy: 'Redis gate + PG',
    xactCommit: 167,
    holdP95Ms: 10.58,
    hikariMax: 1,
    redisCmds: 28821,
  },
];

const SUSTAINED_TABLE = [
  { workload: 'Mixed (8 VU)', strategy: 'PG conditional', dur: '36.4s', holdRps: '22.6', bookings: '83 (2.28/s)', h201: 822, h409: 0, p95: '26.59 ms', max: '2,146 ms', deadlocks: 0, oversold: 0 },
  { workload: 'Mixed (8 VU)', strategy: 'PG pessimistic', dur: '37.0s', holdRps: '22.6', bookings: '83 (2.24/s)', h201: 838, h409: 0, p95: '22.57 ms', max: '2,120 ms', deadlocks: 0, oversold: 0 },
  { workload: 'Mixed (8 VU)', strategy: 'Redis gate + PG', dur: '36.2s', holdRps: '22.6', bookings: '81 (2.24/s)', h201: 819, h409: 0, p95: '22.06 ms', max: '39 ms', deadlocks: 0, oversold: 0 },
  { workload: 'Mixed (24 VU)', strategy: 'PG conditional', dur: '36.5s', holdRps: '68.0', bookings: '248 (6.80/s)', h201: 2345, h409: 135, p95: '64.00 ms', max: '2,196 ms', deadlocks: 0, oversold: 0 },
  { workload: 'Mixed (24 VU)', strategy: 'PG pessimistic', dur: '37.0s', holdRps: '67.9', bookings: '251 (6.79/s)', h201: 2406, h409: 104, p95: '28.06 ms', max: '2,088 ms', deadlocks: 0, oversold: 0 },
  { workload: 'Mixed (24 VU)', strategy: 'Redis gate + PG', dur: '37.0s', holdRps: '67.9', bookings: '251 (6.78/s)', h201: 2396, h409: 118, p95: '24.33 ms', max: '2,112 ms', deadlocks: 0, oversold: 0 },
  { workload: 'Hot seat (24 VU)', strategy: 'PG conditional', dur: '30.1s', holdRps: '191.3', bookings: '0 (contention)', h201: 1, h409: 5759, p95: '15.33 ms', max: '2,135 ms', deadlocks: 0, oversold: 0 },
  { workload: 'Hot seat (24 VU)', strategy: 'PG pessimistic', dur: '30.1s', holdRps: '191.2', bookings: '0 (contention)', h201: 1, h409: 5759, p95: '17.40 ms', max: '2,143 ms', deadlocks: 0, oversold: 0 },
  { workload: 'Hot seat (24 VU)', strategy: 'Redis gate + PG', dur: '30.1s', holdRps: '191.2', bookings: '0 (contention)', h201: 1, h409: 5759, p95: '10.58 ms', max: '2,118 ms', deadlocks: 0, oversold: 0 },
];

/**
 * Verified container failure-recovery results (26 Dec 2026)
 * Source: loadtest/results/failure-recovery-2026-12-26T07-04-04-636Z.json
 */
const FAILURE_SCENARIOS = [
  {
    name: 'Redis outage — strict fail-closed',
    timing: '395 ms recovery after docker start',
    outcome: 'HTTP 503 DOWN on /actuator/health; login, auth/me, and queue endpoints failed closed; AOF queue entry survived restart (pos #1).',
  },
  {
    name: 'Backend SIGKILL after commit (controlled boundary)',
    timing: '7.23 s ready · 8.23 s drain from kill',
    outcome: 'Killed container A with RUSH_OUTBOX_ENABLED=false leaving outbox PENDING (0 tickets). Replacement container drained PENDING → PUBLISHED with 1 ticket and 1 payment.',
  },
  {
    name: 'Signed duplicate webhooks',
    timing: '10/10 + 5/5 replayed cleanly',
    outcome: 'Same-key and cross-key same-providerPaymentId replays returned HTTP 200. Tampered and expired signatures returned 401; conflicting payload returned 422. DB held 1 payment, 1 outbox, 1 ticket.',
  },
  {
    name: 'Expired hold & late-payment refund saga',
    timing: '2.20 s reaper lag (1 s interval)',
    outcome: 'Redis gate cleared on expiry; seat returned AVAILABLE. Late payment from A moved REFUND_REQUIRED → REFUNDED; sole ticket belonged to User B.',
  },
  {
    name: 'Redis outage — non-strict degraded mode',
    timing: '1,188 ms recovery after docker start',
    outcome: '20 hot-seat contenders fell back cleanly to PostgreSQL: 1 winner (201), 19 conflicts (409), 0 unexpected errors, 0 oversold seats.',
  },
];

/**
 * Verified synchronized burst contention results (25 Dec 2026 — KEPT SEPARATE)
 * Source: loadtest/results/benchmark-2026-12-25T16-09-41-659Z.json
 */
const BURST_250_ROWS = [
  { scenario: 'Stampede (100 seats)', strategy: 'PG conditional', vus: 250, accepted: 100, conflict: 150, attemptsPerSec: '825.7', p95: '274.3 ms', oversold: 0 },
  { scenario: 'Stampede (100 seats)', strategy: 'PG pessimistic', vus: 250, accepted: 100, conflict: 150, attemptsPerSec: '1,112.3', p95: '204.5 ms', oversold: 0 },
  { scenario: 'Stampede (100 seats)', strategy: 'Redis gate + PG', vus: 250, accepted: 100, conflict: 150, attemptsPerSec: '1,309.8', p95: '174.6 ms', oversold: 0 },
  { scenario: 'Hot seat (1 seat)', strategy: 'PG conditional', vus: 250, accepted: 1, conflict: 249, attemptsPerSec: '645.6', p95: '354.8 ms', oversold: 0 },
  { scenario: 'Hot seat (1 seat)', strategy: 'PG pessimistic', vus: 250, accepted: 1, conflict: 249, attemptsPerSec: '839.4', p95: '259.3 ms', oversold: 0 },
  { scenario: 'Hot seat (1 seat)', strategy: 'Redis gate + PG', vus: 250, accepted: 1, conflict: 249, attemptsPerSec: '1,830.2', p95: '116.3 ms', oversold: 0 },
];

const PILLARS = [
  {
    icon: Lock,
    title: 'Single-winner seat holds',
    body: 'PostgreSQL enforces exclusive seat ownership with conditional updates, per-hold fencing tokens, and a partial unique index on confirmed reservations. Redis pre-gating only sheds losing bursts early — it never grants final ownership.',
  },
  {
    icon: ShieldCheck,
    title: 'Idempotent payment confirmation',
    body: 'Checkout requests carry an idempotency key fingerprinted against the payload. Retries after timeouts or duplicate provider webhooks return the original result without creating a second booking or charge.',
  },
  {
    icon: Database,
    title: 'Transactional outbox issuance',
    body: 'Confirmed reservations and ticket-issuance events commit inside one database transaction. A background worker drains pending rows with FOR UPDATE SKIP LOCKED so crashes after commit still deliver every digital pass.',
  },
  {
    icon: Layers,
    title: 'Waiting-room admission',
    body: 'High-demand drops gate burst traffic behind a FIFO Redis queue. Admitted visitors receive short-lived HMAC-signed admission tokens verified server-side before seat holds are accepted.',
  },
  {
    icon: Radio,
    title: 'Best-effort live updates',
    body: 'Server-Sent Events push seat changes immediately to connected browsers. Because SSE is non-durable, clients reconnect with jittered backoff and re-fetch authoritative inventory directly from PostgreSQL.',
  },
  {
    icon: RefreshCw,
    title: 'Fail-closed session security',
    body: 'Sessions use HttpOnly cookies paired with double-submit CSRF tokens, origin verification, and HMAC-signed webhooks in strict production mode. Demo checkout is explicitly labeled and never processes real money.',
  },
];

const REPO_SOURCES = [
  { path: 'docs/ARCHITECTURE.md', note: 'System boundaries, locking strategies, and failure modes' },
  { path: 'docs/BENCHMARKS.md', note: 'Full burst, sustained, and failure-recovery tables, caveats, and reproduction commands' },
  { path: 'loadtest/verify-failure-recovery.mjs', note: '5 real Docker container fault-recovery scenarios' },
  { path: 'loadtest/run-sustained-benchmark.mjs', note: 'Rate-paced sustained mixed & hot-seat runner with telemetry' },
  { path: 'loadtest/run-benchmark.mjs', note: 'Synchronized 100/250-VU burst contention suite' },
  { path: 'loadtest/results/failure-recovery-2026-12-26T07-04-04-636Z.json', note: 'Raw container failure-recovery artifact (local)' },
  { path: 'loadtest/results/sustained-2026-12-26T07-05-47-403Z.json', note: 'Raw sustained mixed and hot-seat benchmark artifact (local)' },
];

export function ArchitectureView({ onBackToEvents, onOpenConsole }: Props) {
  return (
    <div className="container site-main-padded arch-page">
      <div className="arch-hero">
        <button className="btn btn-sm btn-ghost arch-back-btn" onClick={onBackToEvents}>
          <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />
          Back to consumer demo
        </button>

        <div className="arch-hero-grid">
          <div>
            <h1 className="arch-title">How Rush prevents double bookings under real contention</h1>
            <p className="arch-lead">
              The Box Office keeps ticketing simple so attendees pick a seat and get a pass. This read-only case study documents the backend invariants, container failure recovery tests, and measured local benchmarks behind it.
            </p>
            <div className="row" style={{ marginTop: 20 }}>
              <button className="btn btn-primary" onClick={onBackToEvents}>
                Try the consumer demo
                <ArrowRight size={15} strokeWidth={1.5} aria-hidden="true" />
              </button>
              <a className="btn" href="#recovery-evidence">
                Jump to recovery and benchmark results
              </a>
            </div>
          </div>

          <aside className="arch-facts-card" aria-label="Stack and invariant summary">
            <div className="arch-fact">
              <span className="arch-fact-label">Source of truth</span>
              <span className="arch-fact-val">PostgreSQL 17</span>
            </div>
            <div className="arch-fact">
              <span className="arch-fact-label">Gate &amp; rate limit</span>
              <span className="arch-fact-val">Redis 7 (AOF, noeviction)</span>
            </div>
            <div className="arch-fact">
              <span className="arch-fact-label">Runtime</span>
              <span className="arch-fact-val">Java 21 · Spring Boot 4.2</span>
            </div>
            <div className="arch-fact">
              <span className="arch-fact-label">Latest verification</span>
              <span className="arch-fact-val">26 Dec 2026 · Local Docker</span>
            </div>
          </aside>
        </div>
      </div>

      {/* Request & Correctness Pipeline */}
      <section className="arch-section" aria-labelledby="arch-flow-heading">
        <div className="arch-section-head">
          <h2 id="arch-flow-heading" className="section-heading">Reservation lifecycle</h2>
          <p className="section-sub">Correctness lives in PostgreSQL constraints, not optimistic client UI</p>
        </div>

        <ol className="arch-pipeline">
          <li className="arch-step">
            <span className="arch-step-num mono">01</span>
            <h3>Queue admission</h3>
            <p>High-demand drops queue visitors in Redis FIFO order until admitted with a short-lived signed token.</p>
          </li>
          <li className="arch-step">
            <span className="arch-step-num mono">02</span>
            <h3>Exclusive hold</h3>
            <p>Optional Redis fast-fail sheds burst losers, then PostgreSQL locks the seat and issues a fencing token.</p>
          </li>
          <li className="arch-step">
            <span className="arch-step-num mono">03</span>
            <h3>Idempotent commit</h3>
            <p>Payment confirmation checks the fencing token and idempotency key, writing booking + outbox atomically.</p>
          </li>
          <li className="arch-step">
            <span className="arch-step-num mono">04</span>
            <h3>Pass delivery</h3>
            <p>Outbox workers mint a unique QR ticket code and broadcast a seat-update signal over SSE.</p>
          </li>
        </ol>
      </section>

      {/* Container Failure Recovery Evidence */}
      <section className="arch-section" id="recovery-evidence" aria-labelledby="recovery-heading">
        <div className="arch-section-head">
          <div>
            <h2 id="recovery-heading" className="section-heading">Real container failure recovery</h2>
            <p className="section-sub">
              Executed 26 Dec 2026 on isolated loopback Docker containers (postgres:17-alpine, redis:7-alpine AOF)
            </p>
          </div>
          <span className="tag ok">
            <CheckCircle2 size={13} strokeWidth={1.75} aria-hidden="true" />
            5 / 5 scenarios passed
          </span>
        </div>

        <div className="arch-recovery-list">
          {FAILURE_SCENARIOS.map((item) => (
            <article className="arch-recovery-item" key={item.name}>
              <div className="arch-recovery-top">
                <div className="row" style={{ gap: 8 }}>
                  <span className="dot ok" aria-hidden="true" />
                  <h3>{item.name}</h3>
                </div>
                <span className="mono arch-recovery-timing">{item.timing}</span>
              </div>
              <p>{item.outcome}</p>
            </article>
          ))}
        </div>

        <div className="notice warn" role="note" style={{ marginBottom: 0 }}>
          <span>
            <strong>Scope boundary:</strong> The SIGKILL recovery test uses a controlled persisted post-commit boundary (<span className="mono">RUSH_OUTBOX_ENABLED=false</span> on container A before <span className="mono">docker kill</span>). It proves PostgreSQL durability and automatic replacement-worker drain (~8.2 s from kill), not arbitrary kernel panic or disk-corruption resilience.
          </span>
        </div>
      </section>

      {/* Sustained Benchmarks (kept strictly separate from synchronized burst) */}
      <section className="arch-section" aria-labelledby="sustained-heading">
        <div className="arch-section-head">
          <div>
            <h2 id="sustained-heading" className="section-heading">Sustained mixed and hot-seat benchmarks</h2>
            <p className="section-sub">
              12 sequential runs (30–35 s each, 10 s warmup excluded) · Single-host Windows/WSL2 loopback (i5-12450HX, 15.7 GiB RAM)
            </p>
          </div>
          <span className="tag">Local measurement · not production capacity</span>
        </div>

        <div className="arch-kpi-strip" aria-label="Sustained benchmark headline measurements">
          <div className="arch-kpi">
            <div className="arch-kpi-val mono">0 / 0 / 0</div>
            <div className="arch-kpi-lbl">Oversold, unexpected errors, and PG deadlocks across all 12 sustained runs</div>
          </div>
          <div className="arch-kpi">
            <div className="arch-kpi-val mono" style={{ color: 'var(--accent-text)' }}>24.33 ms</div>
            <div className="arch-kpi-lbl">24-VU mixed hold P95 with Redis gate (~6.78 completed simulated bookings/s)</div>
          </div>
          <div className="arch-kpi">
            <div className="arch-kpi-val mono">167 vs 321</div>
            <div className="arch-kpi-lbl">Hot-seat PG <span className="mono">xact_commit</span> delta (~48% lower with Redis gate; Hikari max 1 vs 8)</div>
          </div>
        </div>

        <div className="charts-asymmetric">
          <div className="panel">
            <div className="panel-head">
              <h3>24-VU mixed booking P95 latency (ms)</h3>
              <span className="subtle mono">Lower is better · 6.8 bookings/s</span>
            </div>
            <div style={{ width: '100%', height: 260 }}>
              <ResponsiveContainer>
                <BarChart data={SUSTAINED_MIXED_CHART} barGap={6}>
                  <CartesianGrid stroke="rgba(23,21,19,0.08)" vertical={false} />
                  <XAxis
                    dataKey="strategy"
                    tick={{ fill: '#4e473f', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={{ stroke: 'rgba(23,21,19,0.14)' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: '#4e473f', fontSize: 12, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={false}
                    tickLine={false}
                    width={46}
                    unit="ms"
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(23,21,19,0.04)' }}
                    contentStyle={{
                      background: '#fffdf9',
                      border: '1px solid #c4b8a4',
                      borderRadius: 8,
                      fontSize: 12,
                      color: '#171513',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12, color: '#4e473f' }} />
                  <Bar dataKey="holdP95Ms" name="Hold P95 (ms)" fill="#c98816" radius={[3, 3, 0, 0]} />
                  <Bar dataKey="confirmP95Ms" name="Confirm P95 (ms)" fill="#5c544b" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="panel">
            <div className="panel-head">
              <h3>24-VU hot-seat DB offload</h3>
              <span className="subtle mono">1 win / 5,759 409s</span>
            </div>
            <div style={{ width: '100%', height: 260 }}>
              <ResponsiveContainer>
                <BarChart data={SUSTAINED_HOT_PG_OFFLOAD}>
                  <CartesianGrid stroke="rgba(23,21,19,0.08)" vertical={false} />
                  <XAxis
                    dataKey="strategy"
                    tick={{ fill: '#4e473f', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={{ stroke: 'rgba(23,21,19,0.14)' }}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: '#4e473f', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
                    axisLine={false}
                    tickLine={false}
                    width={42}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(23,21,19,0.04)' }}
                    contentStyle={{
                      background: '#fffdf9',
                      border: '1px solid #c4b8a4',
                      borderRadius: 8,
                      fontSize: 12,
                      color: '#171513',
                    }}
                  />
                  <Bar dataKey="xactCommit" name="PG xact_commit Δ" fill="#16653b" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-head">
            <h3>Selected sustained runs (mixed vs single hot seat)</h3>
            <span className="subtle mono">Realistic mixed bookings separated from 409 contention</span>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Workload</th>
                  <th>Strategy</th>
                  <th className="num">Duration</th>
                  <th className="num">Hold RPS</th>
                  <th className="num">Simulated bookings</th>
                  <th className="num">201 / 409</th>
                  <th className="num">Hold P95</th>
                  <th className="num">Max*</th>
                  <th className="num">Deadlocks</th>
                  <th className="num">Oversold</th>
                </tr>
              </thead>
              <tbody>
                {SUSTAINED_TABLE.map((row) => (
                  <tr key={`${row.workload}-${row.strategy}`}>
                    <td>{row.workload}</td>
                    <td>{row.strategy}</td>
                    <td className="num mono">{row.dur}</td>
                    <td className="num mono">{row.holdRps}</td>
                    <td className="num mono">{row.bookings}</td>
                    <td className="num mono">{row.h201} / {row.h409}</td>
                    <td className="num mono">{row.p95}</td>
                    <td className="num mono">{row.max}</td>
                    <td className="num mono">{row.deadlocks}</td>
                    <td className="num">
                      <span className="status-text ok mono">
                        <span className="dot ok" />
                        {row.oversold}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="subtle" style={{ margin: '12px 0 0', lineHeight: 1.55 }}>
            *11 of 12 runs showed one or two ~2.09–2.20 s max tail spikes while P99 stayed 9.6–41.3 ms (102.5 ms for 24-VU conditional mixed). Likely cause is single-host Windows/WSL2 scheduling jitter from spawning <span className="mono">docker stats</span> every 2 s; <span className="mono">pg_deadlocks = 0</span> on every run.
          </p>
        </div>
      </section>

      {/* Separate Synchronized Burst Benchmark */}
      <section className="arch-section" aria-labelledby="burst-heading">
        <div className="arch-section-head">
          <div>
            <h2 id="burst-heading" className="section-heading">Synchronized burst contention (separate test)</h2>
            <p className="section-sub">
              25 Dec 2026 · 250 VUs fired simultaneously at 100 seats or 1 hot seat (non-strict auth flags, loopback)
            </p>
          </div>
          <span className="tag">Hold attempts/sec ≠ ticket sales</span>
        </div>

        <p className="muted" style={{ margin: 0, maxWidth: '72ch', lineHeight: 1.6 }}>
          Burst results measure how fast the system accepts winners and sheds duplicate <span className="mono">409</span> conflicts — for example, the <strong>1,830 hold attempts/sec</strong> peak on a single hot seat consisted of <strong>1 accepted hold and 249 expected 409 rejections</strong>. It is not completed ticket sales or production capacity.
        </p>

        <div className="panel">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Burst scenario</th>
                  <th>Strategy</th>
                  <th className="num">VUs</th>
                  <th className="num">Accepted (201)</th>
                  <th className="num">Rejected (409)</th>
                  <th className="num">Hold attempts/s</th>
                  <th className="num">P95</th>
                  <th className="num">Oversold</th>
                </tr>
              </thead>
              <tbody>
                {BURST_250_ROWS.map((row) => (
                  <tr key={`${row.scenario}-${row.strategy}`}>
                    <td>{row.scenario}</td>
                    <td>{row.strategy}</td>
                    <td className="num mono">{row.vus}</td>
                    <td className="num mono">{row.accepted}</td>
                    <td className="num mono">{row.conflict}</td>
                    <td className="num mono">{row.attemptsPerSec}</td>
                    <td className="num mono">{row.p95}</td>
                    <td className="num">
                      <span className="status-text ok mono">
                        <span className="dot ok" />
                        {row.oversold}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Architecture Guarantees Grid */}
      <section className="arch-section" aria-labelledby="arch-guarantees-heading">
        <div className="arch-section-head">
          <h2 id="arch-guarantees-heading" className="section-heading">Design guarantees</h2>
          <p className="section-sub">Six deliberate boundaries between fast feedback and durable state</p>
        </div>

        <div className="arch-pillars-grid">
          {PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <article className="arch-pillar" key={pillar.title}>
                <Icon size={18} strokeWidth={1.5} className="arch-pillar-icon" aria-hidden="true" />
                <h3>{pillar.title}</h3>
                <p>{pillar.body}</p>
              </article>
            );
          })}
        </div>
      </section>

      {/* Reproducible Local Sources & Docs */}
      <section className="arch-section" aria-labelledby="arch-sources-heading">
        <div className="arch-section-head">
          <h2 id="arch-sources-heading" className="section-heading">Reproducible repository docs &amp; artifacts</h2>
          <p className="section-sub">All scripts and raw JSON evidence live inside this repository</p>
        </div>

        <div className="panel">
          <ul className="arch-source-list">
            {REPO_SOURCES.map((src) => (
              <li key={src.path} className="arch-source-row">
                <span className="arch-source-path mono">
                  <FileCode2 size={14} strokeWidth={1.5} aria-hidden="true" />
                  {src.path}
                </span>
                <span className="subtle">{src.note}</span>
              </li>
            ))}
          </ul>
          <p className="subtle" style={{ margin: '12px 0 0' }}>
            All measurements were collected locally on one machine over loopback. No remote CI benchmark or hosted VPS claim is made.
          </p>
        </div>
      </section>

      {/* Honest Dual Entry Footer CTA */}
      <section className="arch-cta">
        <div>
          <h2>Try the box office, or inspect the admin workbench</h2>
          <p className="muted" style={{ margin: '6px 0 0', maxWidth: 540 }}>
            Public visitors can book any demo event with zero real charges. Stress simulations, outbox replay, and payment ledgers require an authorized admin account — no fault controls are exposed publicly.
          </p>
        </div>
        <div className="row">
          <button className="btn btn-primary" onClick={onBackToEvents}>
            Try consumer demo
            <ArrowRight size={15} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button className="btn" onClick={onOpenConsole}>
            <Terminal size={16} strokeWidth={1.5} aria-hidden="true" />
            Admin console
          </button>
        </div>
      </section>
    </div>
  );
}
