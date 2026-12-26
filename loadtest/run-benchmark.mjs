#!/usr/bin/env node
/**
 * Reproducible local contention benchmark runner for Rush.
 * Uses only Node.js built-ins (no external dependencies or secrets committed).
 *
 * Targets a local non-prod instance where:
 *   - RUSH_CHAOS_ENABLED=true (enables POST /api/simulations/events/{id}/reset)
 *   - RUSH_ENFORCE_AUTH=false, RUSH_ADMISSION_ENFORCE=false, RUSH_ENFORCE_WEBHOOK_SIGNATURE=false
 *   - Seeded demo admin account is available for reset (local dev only)
 *
 * Outputs redacted JSON summary + Markdown table (never logs credentials or tokens).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';

const BASE_URL = (process.env.RUSH_BENCH_BASE_URL || 'http://127.0.0.1:18080').replace(/\/+$/, '');
const EVENT_ID = process.env.RUSH_BENCH_EVENT_ID || '11111111-1111-1111-1111-111111111111';
const ADMIN_EMAIL = process.env.RUSH_BENCH_ADMIN_EMAIL || 'organizer@rush.local';
const ADMIN_PASSWORD = process.env.RUSH_BENCH_ADMIN_PASSWORD || 'organizer123';
const STRATEGIES = (process.env.RUSH_BENCH_STRATEGIES || 'POSTGRES_CONDITIONAL,POSTGRES_PESSIMISTIC,REDIS_GATE_POSTGRES')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const SCENARIOS = (process.env.RUSH_BENCH_SCENARIOS || 'STAMPEDE,HOT_SEAT')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const CONCURRENCY_LEVELS = (process.env.RUSH_BENCH_CONCURRENCY || '100,200')
  .split(',')
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n > 0 && n <= 1000);
const DUPLICATE_WEBHOOKS = Math.max(1, Number(process.env.RUSH_BENCH_DUP_WEBHOOKS || 3));
const RUN_CONFIRM_CHECK = (process.env.RUSH_BENCH_CONFIRM || 'true').toLowerCase() === 'true';
const OUT_DIR = process.env.RUSH_BENCH_OUT_DIR || path.resolve('loadtest/results');
const DOCS_MD_OUT = process.env.RUSH_BENCH_MD_OUT || '';
const WARMUP_VUS = Number(process.env.RUSH_BENCH_WARMUP_VUS || 20);
const REQUEST_TIMEOUT_MS = Number(process.env.RUSH_BENCH_TIMEOUT_MS || 15000);

function assertLocalUrl(raw) {
  const u = new URL(raw);
  const host = u.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== 'host.docker.internal') {
    throw new Error(`Refusing to benchmark non-local host: ${host}. Only local disposable fixtures are allowed.`);
  }
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return round2(sorted[lo]);
  const weight = idx - lo;
  return round2(sorted[lo] * (1 - weight) + sorted[hi] * weight);
}

function summarizeLatencies(values) {
  if (values.length === 0) {
    return { min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    min: round2(sorted[0]),
    mean: round2(sum / sorted.length),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: round2(sorted[sorted.length - 1]),
  };
}

async function fetchWithTimeout(url, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function loginAdmin() {
  if (process.env.RUSH_BENCH_ADMIN_TOKEN) {
    return process.env.RUSH_BENCH_ADMIN_TOKEN;
  }
  const res = await fetchWithTimeout(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!res.ok) {
    throw new Error(`Admin login failed with HTTP ${res.status}. Ensure local dev fixture has seeded demo users.`);
  }
  const body = await res.json();
  if (!body.token) {
    throw new Error('Admin login succeeded but did not return a bearer token.');
  }
  return body.token;
}

async function resetEvent(token) {
  const res = await fetchWithTimeout(`${BASE_URL}/api/simulations/events/${EVENT_ID}/reset`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Event reset failed: HTTP ${res.status} (${text.slice(0, 200)})`);
  }
}

async function getSeats() {
  const res = await fetchWithTimeout(`${BASE_URL}/api/events/${EVENT_ID}/seats`);
  if (!res.ok) throw new Error(`Failed to load seats: HTTP ${res.status}`);
  const seats = await res.json();
  if (!Array.isArray(seats) || seats.length === 0) {
    throw new Error(`Event ${EVENT_ID} has no seats`);
  }
  return seats;
}

async function getMetrics() {
  const res = await fetchWithTimeout(`${BASE_URL}/api/events/${EVENT_ID}/metrics`);
  if (!res.ok) throw new Error(`Failed to load event metrics: HTTP ${res.status}`);
  return res.json();
}

async function waitForOutboxDrain(timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const m = await getMetrics();
    if (m.pendingOutboxEvents === 0) return m;
    await new Promise((r) => setTimeout(r, 200));
  }
  return getMetrics();
}

async function runSingleBurst({ token, scenario, strategy, vus, confirmPayments, duplicateWebhooks, runTag }) {
  await resetEvent(token);
  const seats = await getSeats();
  const seatIds = seats.map((s) => s.id);

  const latencies = [];
  const acceptedHolds = [];
  let accepted = 0;
  let rejectedConflict = 0;
  let rateLimited = 0;
  let unexpectedErrors = 0;
  const errorStatuses = {};

  const burstStart = performance.now();
  const tasks = Array.from({ length: vus }, async (_, idx) => {
    const seatId = scenario === 'HOT_SEAT' ? seatIds[0] : seatIds[idx % seatIds.length];
    const userId = `bench-${runTag}-${idx}`;
    const t0 = performance.now();
    try {
      const res = await fetchWithTimeout(`${BASE_URL}/api/reservations/holds`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId: EVENT_ID, seatId, userId, strategy }),
      });
      const dt = performance.now() - t0;
      latencies.push(dt);
      if (res.status === 201) {
        accepted += 1;
        if (confirmPayments) {
          const data = await res.json();
          acceptedHolds.push({ hold: data, userId });
        } else {
          await res.arrayBuffer();
        }
      } else if (res.status === 409) {
        rejectedConflict += 1;
        await res.arrayBuffer();
      } else if (res.status === 429) {
        rateLimited += 1;
        await res.arrayBuffer();
      } else {
        unexpectedErrors += 1;
        const key = String(res.status);
        errorStatuses[key] = (errorStatuses[key] || 0) + 1;
        await res.arrayBuffer();
      }
    } catch (err) {
      latencies.push(performance.now() - t0);
      unexpectedErrors += 1;
      const key = err?.name === 'AbortError' ? 'timeout' : 'network_error';
      errorStatuses[key] = (errorStatuses[key] || 0) + 1;
    }
  });
  await Promise.all(tasks);
  const burstDurationMs = performance.now() - burstStart;

  let confirmAccepted = 0;
  let confirmReplayed = 0;
  let confirmUnexpectedErrors = 0;
  let confirmDurationMs = 0;
  const confirmLatencies = [];

  if (confirmPayments && acceptedHolds.length > 0) {
    const cStart = performance.now();
    const webhookTasks = [];
    for (const { hold, userId } of acceptedHolds) {
      const key = `bench-pay-${hold.reservationId}`;
      const body = JSON.stringify({
        reservationId: hold.reservationId,
        holdToken: hold.holdToken,
        userId,
        providerPaymentId: key,
        succeed: true,
        crashAfterCommit: false,
      });
      for (let d = 0; d < duplicateWebhooks; d++) {
        webhookTasks.push(
          (async () => {
            const wt0 = performance.now();
            try {
              const res = await fetchWithTimeout(`${BASE_URL}/api/payments/webhook`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Idempotency-Key': key,
                },
                body,
              });
              confirmLatencies.push(performance.now() - wt0);
              if (res.status === 200) {
                const payload = await res.json();
                if (payload.replayed) confirmReplayed += 1;
                else confirmAccepted += 1;
              } else {
                confirmUnexpectedErrors += 1;
                await res.arrayBuffer();
              }
            } catch {
              confirmLatencies.push(performance.now() - wt0);
              confirmUnexpectedErrors += 1;
            }
          })(),
        );
      }
    }
    await Promise.all(webhookTasks);
    confirmDurationMs = performance.now() - cStart;
  }

  const metrics = confirmPayments ? await waitForOutboxDrain(10000) : await getMetrics();

  const throughputRps = burstDurationMs > 0 ? round2((vus / burstDurationMs) * 1000) : 0;
  const expectedWinners = scenario === 'HOT_SEAT' ? 1 : Math.min(vus, seatIds.length);
  const invariants = {
    zeroOversold: metrics.oversoldSeats === 0,
    zeroUnexpectedHoldErrors: unexpectedErrors === 0,
    zeroRateLimited: rateLimited === 0,
    exactWinners: accepted === expectedWinners,
    ...(confirmPayments
      ? {
          zeroUnexpectedConfirmErrors: confirmUnexpectedErrors === 0,
          exactConfirmedReservations: metrics.confirmedReservations === accepted,
          exactTicketsIssued: metrics.ticketsIssued === accepted && metrics.pendingOutboxEvents === 0,
          exactDuplicateReplays: confirmReplayed === accepted * (duplicateWebhooks - 1),
        }
      : {}),
  };

  return {
    scenario,
    strategy,
    vus,
    seatsAvailable: seatIds.length,
    confirmPayments,
    duplicateWebhooks: confirmPayments ? duplicateWebhooks : 0,
    attempted: vus,
    accepted,
    rejectedConflict,
    rateLimited,
    unexpectedErrors,
    errorStatuses,
    durationMs: round2(burstDurationMs),
    throughputRps,
    latencyMs: summarizeLatencies(latencies),
    confirm: confirmPayments
      ? {
          requests: acceptedHolds.length * duplicateWebhooks,
          accepted: confirmAccepted,
          replayed: confirmReplayed,
          unexpectedErrors: confirmUnexpectedErrors,
          durationMs: round2(confirmDurationMs),
          latencyMs: summarizeLatencies(confirmLatencies),
        }
      : null,
    postRunMetrics: {
      heldSeats: metrics.heldSeats,
      bookedSeats: metrics.bookedSeats,
      confirmedReservations: metrics.confirmedReservations,
      ticketsIssued: metrics.ticketsIssued,
      pendingOutboxEvents: metrics.pendingOutboxEvents,
      oversoldSeats: metrics.oversoldSeats,
    },
    invariants,
    allInvariantsPassed: Object.values(invariants).every(Boolean),
  };
}

function toMarkdownTable(results) {
  const header = [
    '| Scenario | Strategy | VUs | Accepted | 409 Conflict | 429 | Err | RPS | P50 (ms) | P95 (ms) | P99 (ms) | Confirmed | Tickets | Replays | Oversold |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  const rows = results.map((r) => {
    const replays = r.confirm ? r.confirm.replayed : '—';
    return `| \`${r.scenario}\` | \`${r.strategy}\` | ${r.vus} | ${r.accepted} | ${r.rejectedConflict} | ${r.rateLimited} | ${r.unexpectedErrors} | ${r.throughputRps} | ${r.latencyMs.p50 ?? '—'} | ${r.latencyMs.p95 ?? '—'} | ${r.latencyMs.p99 ?? '—'} | ${r.postRunMetrics.confirmedReservations} | ${r.postRunMetrics.ticketsIssued} | ${replays} | **${r.postRunMetrics.oversoldSeats}** |`;
  });
  return [...header, ...rows].join('\n');
}

async function main() {
  assertLocalUrl(BASE_URL);
  const startedAt = new Date().toISOString();

  const overviewRes = await fetchWithTimeout(`${BASE_URL}/api/stats/overview`);
  if (!overviewRes.ok) {
    throw new Error(`Target overview endpoint returned HTTP ${overviewRes.status}`);
  }
  const overview = await overviewRes.json();
  if (!overview.chaosEnabled) {
    throw new Error('Target reports chaosEnabled=false. Run benchmarks only against an isolated local dev fixture.');
  }

  const token = await loginAdmin();

  // Warm up JVM/connection pools/Redis Lua scripts before recording measured runs.
  if (WARMUP_VUS > 0) {
    for (const strategy of STRATEGIES) {
      await runSingleBurst({
        token,
        scenario: 'STAMPEDE',
        strategy,
        vus: WARMUP_VUS,
        confirmPayments: false,
        duplicateWebhooks: 1,
        runTag: `warmup-${strategy}-${Date.now()}`,
      });
    }
  }

  const results = [];
  for (const scenario of SCENARIOS) {
    for (const vus of CONCURRENCY_LEVELS) {
      for (const strategy of STRATEGIES) {
        const shouldConfirm = RUN_CONFIRM_CHECK && vus === CONCURRENCY_LEVELS[0];
        const runTag = `${scenario}-${strategy}-${vus}-${Date.now()}`;
        const r = await runSingleBurst({
          token,
          scenario,
          strategy,
          vus,
          confirmPayments: shouldConfirm,
          duplicateWebhooks: DUPLICATE_WEBHOOKS,
          runTag,
        });
        results.push(r);
        console.log(
          `[${r.scenario}] strategy=${r.strategy} vus=${r.vus} accepted=${r.accepted} 409=${r.rejectedConflict} 429=${r.rateLimited} err=${r.unexpectedErrors} rps=${r.throughputRps} p50=${r.latencyMs.p50}ms p95=${r.latencyMs.p95}ms p99=${r.latencyMs.p99}ms oversold=${r.postRunMetrics.oversoldSeats} pass=${r.allInvariantsPassed}`,
        );
      }
    }
  }

  // Restore clean event state after benchmark suite.
  await resetEvent(token);

  const report = {
    schemaVersion: 1,
    runner: 'node-http (loadtest/run-benchmark.mjs)',
    startedAt,
    completedAt: new Date().toISOString(),
    environment: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpuModel: os.cpus()[0]?.model || 'unknown',
      logicalCpus: os.cpus().length,
      totalMemoryGiB: round2(os.totalmem() / 1024 ** 3),
      nodeVersion: process.version,
      targetBaseUrl: BASE_URL,
      targetEventId: EVENT_ID,
      virtualThreadsEnabled: overview.virtualThreadsEnabled,
      holdTtlSeconds: overview.holdTtlSeconds,
    },
    config: {
      scenarios: SCENARIOS,
      strategies: STRATEGIES,
      concurrencyLevels: CONCURRENCY_LEVELS,
      warmupVusPerStrategy: WARMUP_VUS,
      confirmPaymentsOnFirstConcurrencyLevel: RUN_CONFIRM_CHECK,
      duplicateWebhooksPerAcceptedHold: DUPLICATE_WEBHOOKS,
      requestTimeoutMs: REQUEST_TIMEOUT_MS,
    },
    summary: {
      totalRuns: results.length,
      allInvariantsPassed: results.every((r) => r.allInvariantsPassed),
      totalOversoldSeats: results.reduce((acc, r) => acc + r.postRunMetrics.oversoldSeats, 0),
      totalUnexpectedErrors: results.reduce(
        (acc, r) => acc + r.unexpectedErrors + (r.confirm?.unexpectedErrors || 0),
        0,
      ),
    },
    results,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = startedAt.replace(/[:.]/g, '-');
  const jsonPath = path.join(OUT_DIR, `benchmark-${stamp}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));

  const md = [
    '# Rush Reproducible Contention Benchmark Report',
    '',
    `- **Date (UTC):** ${report.completedAt}`,
    `- **Runner:** \`${report.runner}\``,
    `- **Host:** ${report.environment.platform} ${report.environment.release} (${report.environment.arch}), ${report.environment.logicalCpus} logical CPUs, ${report.environment.totalMemoryGiB} GiB RAM, Node ${report.environment.nodeVersion}`,
    `- **Target:** \`${BASE_URL}\` (virtual threads: \`${overview.virtualThreadsEnabled}\`, event: \`${EVENT_ID}\`, hold TTL: \`${overview.holdTtlSeconds}s\`)`,
    `- **All invariants passed:** \`${report.summary.allInvariantsPassed}\` (${report.summary.totalRuns} runs, oversold: \`${report.summary.totalOversoldSeats}\`, unexpected errors: \`${report.summary.totalUnexpectedErrors}\`)`,
    '',
    toMarkdownTable(results),
    '',
    '_Note: Measured on an isolated single-host local Docker Compose stack. Not a production capacity claim._',
  ].join('\n');

  const mdPath = path.join(OUT_DIR, `benchmark-${stamp}.md`);
  fs.writeFileSync(mdPath, `${md}\n`);
  if (DOCS_MD_OUT) {
    fs.mkdirSync(path.dirname(DOCS_MD_OUT), { recursive: true });
    fs.writeFileSync(DOCS_MD_OUT, `${md}\n`);
  }

  console.log(`\nSaved JSON report: ${jsonPath}`);
  console.log(`Saved Markdown report: ${mdPath}`);

  if (!report.summary.allInvariantsPassed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
