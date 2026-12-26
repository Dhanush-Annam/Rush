#!/usr/bin/env node
/**
 * Bounded, repeatable sustained performance benchmark runner for Rush (Phase F).
 *
 * Distinct from `run-benchmark.mjs` (synchronized burst spikes). This runner executes:
 *   1. `SUSTAINED_MIXED`: Warmup + 30–60s steady rate-paced mixed workload on disposable
 *      480-seat events (65% hold-and-release, 25% hot-window contention, 10% completed
 *      simulated bookings via payment webhook + outbox ticket issuance).
 *   2. `SUSTAINED_HOT_SEAT`: Warmup + 30s steady hot-seat contention run (clearly separated
 *      from mixed completed bookings so conflict rejection throughput is never conflated
 *      with real completed booking throughput).
 *
 * Safety guardrails:
 *   - Loopback hostnames only (`127.0.0.1`, `localhost`, `::1`, `host.docker.internal`).
 *   - Requires `RUSH_BENCH_ISOLATED=true` (or `--confirm-isolated`).
 *   - Refuses default preview ports `3000` and `8080` unless `RUSH_BENCH_ALLOW_DEFAULT_PORT=true`.
 *   - Bounded duration (<= 120s per cell) and bounded concurrency (<= 64 workers).
 *   - Never commits or logs secrets/tokens.
 *
 * Telemetry captured per measurement window (when container names are passed via env):
 *   - `docker stats --no-stream` CPU% & memory MiB per service
 *   - `/api/ops/system` Hikari active/idle/pending/max, JVM heap, Redis ping
 *   - PostgreSQL `pg_stat_database` delta (xact_commit/rollback, blks_hit/read, deadlocks)
 *   - Redis `INFO stats` delta (total_commands_processed, keyspace_hits/misses)
 *   If telemetry cannot be collected, fields are explicitly marked `null` with a `reason`.
 */
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';

const args = new Set(process.argv.slice(2));
const BASE_URL = (process.env.RUSH_BENCH_BASE_URL || 'http://127.0.0.1:18081').replace(/\/+$/, '');
const ADMIN_EMAIL = process.env.RUSH_BENCH_ADMIN_EMAIL || 'organizer@rush.local';
const ADMIN_PASSWORD = process.env.RUSH_BENCH_ADMIN_PASSWORD || 'organizer123';
const ISOLATED_CONFIRMED = args.has('--confirm-isolated') || (process.env.RUSH_BENCH_ISOLATED || '').toLowerCase() === 'true';
const ALLOW_DEFAULT_PORT = (process.env.RUSH_BENCH_ALLOW_DEFAULT_PORT || '').toLowerCase() === 'true';

const STRATEGIES = (process.env.RUSH_BENCH_STRATEGIES || 'POSTGRES_CONDITIONAL,POSTGRES_PESSIMISTIC,REDIS_GATE_POSTGRES')
  .split(',').map((s) => s.trim()).filter(Boolean);
const SCENARIOS = (process.env.RUSH_BENCH_SCENARIOS || 'SUSTAINED_MIXED,SUSTAINED_HOT_SEAT')
  .split(',').map((s) => s.trim()).filter(Boolean);

const WARMUP_SECONDS = clamp(Number(process.env.RUSH_BENCH_WARMUP_SECONDS || 10), 0, 30);
const MIXED_DURATION_SECONDS = clamp(Number(process.env.RUSH_BENCH_MIXED_DURATION_SECONDS || 45), 5, 120);
const HOT_DURATION_SECONDS = clamp(Number(process.env.RUSH_BENCH_HOT_DURATION_SECONDS || 30), 5, 120);
const CONCURRENCY_STEPS = (process.env.RUSH_BENCH_CONCURRENCY_STEPS || '8,24')
  .split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 1 && n <= 64);
const MIXED_TARGET_RPS_PER_WORKER = clamp(Number(process.env.RUSH_BENCH_MIXED_TARGET_RPS_PER_WORKER || 3), 0.5, 20);
const HOT_TARGET_RPS_PER_WORKER = clamp(Number(process.env.RUSH_BENCH_HOT_TARGET_RPS_PER_WORKER || 8), 0.5, 30);
const THINK_TIME_MS = clamp(Number(process.env.RUSH_BENCH_THINK_TIME_MS || 50), 0, 500);
const REQUEST_TIMEOUT_MS = clamp(Number(process.env.RUSH_BENCH_TIMEOUT_MS || 10000), 1000, 30000);
const TELEMETRY_INTERVAL_MS = clamp(Number(process.env.RUSH_BENCH_TELEMETRY_MS || 2000), 1000, 10000);
const OUT_DIR = process.env.RUSH_BENCH_OUT_DIR || path.resolve('loadtest/results');

// Optional isolated container names for docker stats + DB/Redis signals
const TELEMETRY_CONTAINERS = (process.env.RUSH_BENCH_CONTAINERS || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
const PG_CONTAINER = process.env.RUSH_BENCH_PG_CONTAINER || '';
const PG_DB = process.env.RUSH_BENCH_PG_DB || 'rush_phasef';
const PG_USER = process.env.RUSH_BENCH_PG_USER || 'rush_phasef';
const REDIS_CONTAINER = process.env.RUSH_BENCH_REDIS_CONTAINER || '';

function clamp(v, lo, hi) {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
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
  return round2(sorted[lo] * (1 - (idx - lo)) + sorted[hi] * (idx - lo));
}

function summarize(values) {
  if (!values || values.length === 0) {
    return { count: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    min: round2(sorted[0]),
    mean: round2(sum / sorted.length),
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: round2(sorted[sorted.length - 1]),
  };
}

function assertSafeTarget(raw) {
  if (!ISOLATED_CONFIRMED) {
    throw new Error('Refusing to run sustained load test without --confirm-isolated or RUSH_BENCH_ISOLATED=true.');
  }
  const u = new URL(raw);
  const host = u.hostname;
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== 'host.docker.internal') {
    throw new Error(`Refusing non-local target host: ${host}`);
  }
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  if ((port === '3000' || port === '8080') && !ALLOW_DEFAULT_PORT) {
    throw new Error(`Refusing default preview port ${port} to protect local demo stack. Use an isolated loopback port (e.g. 18081).`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function execDocker(dockerArgs, timeout = 8000) {
  return execFileSync('docker', dockerArgs, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout,
  }).trim();
}

function parseMemMiB(raw) {
  // e.g. "214.5MiB / 7.614GiB"
  const first = String(raw || '').split('/')[0].trim();
  const m = first.match(/^([0-9.]+)\s*(B|KiB|MiB|GiB|kB|MB|GB)$/i);
  if (!m) return null;
  const val = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === 'b') return round2(val / 1024 ** 2);
  if (unit === 'kib' || unit === 'kb') return round2(val / 1024);
  if (unit === 'mib' || unit === 'mb') return round2(val);
  if (unit === 'gib' || unit === 'gb') return round2(val * 1024);
  return null;
}

function parsePct(raw) {
  const m = String(raw || '').match(/^([0-9.]+)%/);
  return m ? round2(Number(m[1])) : null;
}

function sampleDockerStats() {
  if (TELEMETRY_CONTAINERS.length === 0) return { available: false, reason: 'RUSH_BENCH_CONTAINERS not configured', services: {} };
  try {
    const out = execDocker(['stats', '--no-stream', '--format', '{{json .}}', ...TELEMETRY_CONTAINERS], 10000);
    const services = {};
    for (const line of out.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const obj = JSON.parse(line);
      services[obj.Name] = {
        cpuPct: parsePct(obj.CPUPerc),
        memUsedMiB: parseMemMiB(obj.MemUsage),
        memPct: parsePct(obj.MemPerc),
        pids: Number(obj.PIDs) || null,
      };
    }
    return { available: true, services };
  } catch (err) {
    return { available: false, reason: err.message, services: {} };
  }
}

function readPgStats() {
  if (!PG_CONTAINER) return null;
  try {
    const raw = execDocker([
      'exec', PG_CONTAINER, 'psql', '-U', PG_USER, '-d', PG_DB, '-tAc',
      `SELECT xact_commit, xact_rollback, blks_read, blks_hit, deadlocks, numbackends FROM pg_stat_database WHERE datname = '${PG_DB}';`,
    ]);
    const parts = raw.split('|').map(Number);
    if (parts.length < 6 || parts.some(Number.isNaN)) return null;
    return {
      xactCommit: parts[0],
      xactRollback: parts[1],
      blksRead: parts[2],
      blksHit: parts[3],
      deadlocks: parts[4],
      numBackends: parts[5],
    };
  } catch {
    return null;
  }
}

function readRedisStats() {
  if (!REDIS_CONTAINER) return null;
  try {
    const raw = execDocker(['exec', REDIS_CONTAINER, 'redis-cli', 'INFO', 'stats']);
    const map = {};
    for (const line of raw.split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx > 0) map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
    return {
      totalCommandsProcessed: Number(map.total_commands_processed ?? 0),
      keyspaceHits: Number(map.keyspace_hits ?? 0),
      keyspaceMisses: Number(map.keyspace_misses ?? 0),
      instantaneousOpsPerSec: Number(map.instantaneous_ops_per_sec ?? 0),
    };
  } catch {
    return null;
  }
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
  if (process.env.RUSH_BENCH_ADMIN_TOKEN) return process.env.RUSH_BENCH_ADMIN_TOKEN;
  const res = await fetchWithTimeout(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!res.ok) throw new Error(`Admin login failed HTTP ${res.status}`);
  const body = await res.json();
  if (!body.token) throw new Error('Admin login did not return token');
  return body.token;
}

async function createDisposableEvent(token, label) {
  const res = await fetchWithTimeout(`${BASE_URL}/api/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      name: `PhaseF Bench ${label}`,
      venue: 'Isolated Local Loopback Arena',
      category: 'CONCERT',
      description: 'Disposable synthetic sustained benchmark fixture',
      organizer: 'Phase F Harness',
      rows: 20,
      cols: 24,
      maxSeatsPerUser: 4,
      vipPriceCents: 150000,
      goldPriceCents: 100000,
      silverPriceCents: 60000,
      status: 'LIVE',
    }),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Failed creating disposable event: HTTP ${res.status} (${t.slice(0, 200)})`);
  }
  const ev = await res.json();
  const seatsRes = await fetchWithTimeout(`${BASE_URL}/api/events/${ev.id}/seats`);
  if (!seatsRes.ok) throw new Error(`Failed loading seats for disposable event ${ev.id}`);
  const seats = await seatsRes.json();
  return { eventId: ev.id, seatIds: seats.map((s) => s.id) };
}

async function getEventMetrics(eventId) {
  const res = await fetchWithTimeout(`${BASE_URL}/api/events/${eventId}/metrics`);
  if (!res.ok) throw new Error(`Metrics HTTP ${res.status} for ${eventId}`);
  return res.json();
}

async function waitOutboxDrain(eventId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const m = await getEventMetrics(eventId);
    if (m.pendingOutboxEvents === 0) return m;
    await sleep(300);
  }
  return getEventMetrics(eventId);
}

function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replaceAll('"', '""')}"` : s;
}

async function runPhase({ scenario, strategy, vus, durationSeconds, targetRpsPerWorker, pools, adminToken, collectTelemetry, telemetryRows, runTag }) {
  const allOps = [];
  const outcomes = {
    holdAccepted: [],
    holdConflict: [],
    holdRateLimited: [],
    holdUnexpectedError: [],
    releaseOk: [],
    releaseError: [],
    confirmAccepted: [],
    confirmReplayed: [],
    confirmUnexpectedError: [],
  };
  const errorCounts = {};
  let offeredOps = 0;
  let completedBookings = 0;
  let totalHoldAttempts = 0;
  let totalReleaseAttempts = 0;
  let totalConfirmAttempts = 0;

  const pgBefore = collectTelemetry ? readPgStats() : null;
  const redisBefore = collectTelemetry ? readRedisStats() : null;
  const dockerSamples = [];
  const opsSamples = [];

  let stopSampling = false;
  const samplerPromise = collectTelemetry
    ? (async () => {
        while (!stopSampling) {
          const ts = new Date().toISOString();
          const ds = sampleDockerStats();
          if (ds.available) dockerSamples.push({ ts, services: ds.services });
          let ops = null;
          try {
            const r = await fetchWithTimeout(`${BASE_URL}/api/ops/system`, {
              headers: { Authorization: `Bearer ${adminToken}` },
            });
            if (r.ok) {
              ops = await r.json();
              opsSamples.push({ ts, ops });
            }
          } catch {
            ops = null;
          }
          if (telemetryRows) {
            telemetryRows.push({
              timestamp: ts,
              scenario,
              strategy,
              vus,
              hikariActive: ops?.hikariActive ?? '',
              hikariPending: ops?.hikariPending ?? '',
              hikariMax: ops?.hikariMax ?? '',
              heapUsedMb: ops?.heapUsedMb ?? '',
              redisUp: ops?.redisUp ?? '',
              redisPingMs: ops?.redisPingMs ?? '',
              pendingOutbox: ops?.pendingOutbox ?? '',
              servicesJson: ds.available ? JSON.stringify(ds.services) : '',
            });
          }
          await sleep(TELEMETRY_INTERVAL_MS);
        }
      })()
    : Promise.resolve();

  const startMs = performance.now();
  const endMs = startMs + durationSeconds * 1000;
  const intervalMs = 1000 / targetRpsPerWorker;

  // Assign disposable booking pool index atomically across workers so bookings don't collide.
  let bookCursor = 0;
  let seq = 0;
  const totalBookableSeats = pools.reduce((acc, p) => acc + p.bookableSeatIds.length, 0);

  const workerTasks = Array.from({ length: vus }, async (_, wIdx) => {
    let nextTick = performance.now() + (wIdx * intervalMs) / vus;
    while (performance.now() < endMs) {
      const wait = nextTick - performance.now();
      if (wait > 0) await sleep(wait);
      if (performance.now() >= endMs) break;
      nextTick += intervalMs;

      const mySeq = ++seq;
      offeredOps += 1;
      const userId = `sf-${runTag}-w${wIdx}-${mySeq}`;

      if (scenario === 'SUSTAINED_HOT_SEAT') {
        const p = pools[0];
        const seatId = p.hotSeatIds[0];
        totalHoldAttempts += 1;
        const t0 = performance.now();
        try {
          const res = await fetchWithTimeout(`${BASE_URL}/api/reservations/holds`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ eventId: p.eventId, seatId, userId, strategy }),
          });
          const dt = performance.now() - t0;
          allOps.push(dt);
          if (res.status === 201) {
            outcomes.holdAccepted.push(dt);
            const hold = await res.json();
            // Immediately release so the hot seat stays contested across the entire 30s window?
            // Actually keep hot-seat pure contention (after 1st winner, remaining are 409s), matching HOT_SEAT semantics!
            void hold;
          } else if (res.status === 409) {
            outcomes.holdConflict.push(dt);
            await res.arrayBuffer();
          } else if (res.status === 429) {
            outcomes.holdRateLimited.push(dt);
            await res.arrayBuffer();
          } else {
            outcomes.holdUnexpectedError.push(dt);
            errorCounts[`hold_${res.status}`] = (errorCounts[`hold_${res.status}`] || 0) + 1;
            await res.arrayBuffer();
          }
        } catch (err) {
          const dt = performance.now() - t0;
          allOps.push(dt);
          outcomes.holdUnexpectedError.push(dt);
          const k = err?.name === 'AbortError' ? 'hold_timeout' : 'hold_network';
          errorCounts[k] = (errorCounts[k] || 0) + 1;
        }
        continue;
      }

      // SUSTAINED_MIXED: 65% hold+release, 25% hot-window contention, 10% completed simulated booking
      const bucket = mySeq % 20;
      const isBook = bucket < 2 && bookCursor < totalBookableSeats;
      const isHot = !isBook && bucket < 7;

      let pool;
      let seatId;
      if (isBook) {
        const idx = bookCursor++;
        let rem = idx;
        for (const p of pools) {
          if (rem < p.bookableSeatIds.length) {
            pool = p;
            seatId = p.bookableSeatIds[rem];
            break;
          }
          rem -= p.bookableSeatIds.length;
        }
      } else if (isHot) {
        pool = pools[0];
        seatId = pool.hotSeatIds[mySeq % pool.hotSeatIds.length];
      } else {
        pool = pools[mySeq % pools.length];
        seatId = pool.reusableSeatIds[(mySeq + wIdx * 17) % pool.reusableSeatIds.length];
      }

      totalHoldAttempts += 1;
      const t0 = performance.now();
      let hold = null;
      try {
        const res = await fetchWithTimeout(`${BASE_URL}/api/reservations/holds`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ eventId: pool.eventId, seatId, userId, strategy }),
        });
        const dt = performance.now() - t0;
        allOps.push(dt);
        if (res.status === 201) {
          outcomes.holdAccepted.push(dt);
          hold = await res.json();
        } else if (res.status === 409) {
          outcomes.holdConflict.push(dt);
          await res.arrayBuffer();
        } else if (res.status === 429) {
          outcomes.holdRateLimited.push(dt);
          await res.arrayBuffer();
        } else {
          outcomes.holdUnexpectedError.push(dt);
          errorCounts[`hold_${res.status}`] = (errorCounts[`hold_${res.status}`] || 0) + 1;
          await res.arrayBuffer();
        }
      } catch (err) {
        const dt = performance.now() - t0;
        allOps.push(dt);
        outcomes.holdUnexpectedError.push(dt);
        const k = err?.name === 'AbortError' ? 'hold_timeout' : 'hold_network';
        errorCounts[k] = (errorCounts[k] || 0) + 1;
      }

      if (!hold) continue;

      if (isBook) {
        totalConfirmAttempts += 1;
        const payKey = `sf-pay-${hold.reservationId}`;
        const wt0 = performance.now();
        try {
          const wRes = await fetchWithTimeout(`${BASE_URL}/api/payments/webhook`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': payKey },
            body: JSON.stringify({
              reservationId: hold.reservationId,
              holdToken: hold.holdToken,
              userId,
              providerPaymentId: payKey,
              succeed: true,
              crashAfterCommit: false,
            }),
          });
          const wdt = performance.now() - wt0;
          if (wRes.status === 200) {
            const p = await wRes.json();
            if (p.replayed) outcomes.confirmReplayed.push(wdt);
            else {
              outcomes.confirmAccepted.push(wdt);
              if (p.reservationStatus === 'CONFIRMED') completedBookings += 1;
            }
          } else {
            outcomes.confirmUnexpectedError.push(wdt);
            errorCounts[`confirm_${wRes.status}`] = (errorCounts[`confirm_${wRes.status}`] || 0) + 1;
            await wRes.arrayBuffer();
          }
        } catch (err) {
          outcomes.confirmUnexpectedError.push(performance.now() - wt0);
          errorCounts[err?.name === 'AbortError' ? 'confirm_timeout' : 'confirm_network'] =
            (errorCounts[err?.name === 'AbortError' ? 'confirm_timeout' : 'confirm_network'] || 0) + 1;
        }
      } else {
        if (THINK_TIME_MS > 0) await sleep(THINK_TIME_MS);
        totalReleaseAttempts += 1;
        const rt0 = performance.now();
        try {
          const rRes = await fetchWithTimeout(`${BASE_URL}/api/reservations/${hold.reservationId}/release`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId, holdToken: hold.holdToken }),
          });
          const rdt = performance.now() - rt0;
          if (rRes.status === 200) outcomes.releaseOk.push(rdt);
          else {
            outcomes.releaseError.push(rdt);
            errorCounts[`release_${rRes.status}`] = (errorCounts[`release_${rRes.status}`] || 0) + 1;
          }
          await rRes.arrayBuffer();
        } catch (err) {
          outcomes.releaseError.push(performance.now() - rt0);
          errorCounts[err?.name === 'AbortError' ? 'release_timeout' : 'release_network'] =
            (errorCounts[err?.name === 'AbortError' ? 'release_timeout' : 'release_network'] || 0) + 1;
        }
      }
    }
  });

  await Promise.all(workerTasks);
  const actualDurationS = (performance.now() - startMs) / 1000;
  stopSampling = true;
  await samplerPromise;

  const pgAfter = collectTelemetry ? readPgStats() : null;
  const redisAfter = collectTelemetry ? readRedisStats() : null;

  // Summarize telemetry
  const serviceSummary = {};
  for (const name of TELEMETRY_CONTAINERS) {
    const cpus = dockerSamples.map((s) => s.services[name]?.cpuPct).filter((v) => typeof v === 'number');
    const mems = dockerSamples.map((s) => s.services[name]?.memUsedMiB).filter((v) => typeof v === 'number');
    serviceSummary[name] = {
      samples: cpus.length,
      cpuPctMean: cpus.length ? round2(cpus.reduce((a, b) => a + b, 0) / cpus.length) : null,
      cpuPctMax: cpus.length ? round2(Math.max(...cpus)) : null,
      memMiBMean: mems.length ? round2(mems.reduce((a, b) => a + b, 0) / mems.length) : null,
      memMiBMax: mems.length ? round2(Math.max(...mems)) : null,
    };
  }

  const hikariActive = opsSamples.map((s) => s.ops.hikariActive).filter((v) => typeof v === 'number');
  const hikariPending = opsSamples.map((s) => s.ops.hikariPending).filter((v) => typeof v === 'number');
  const heapUsed = opsSamples.map((s) => s.ops.heapUsedMb).filter((v) => typeof v === 'number');

  const pgDelta = pgBefore && pgAfter
    ? {
        xactCommit: pgAfter.xactCommit - pgBefore.xactCommit,
        xactRollback: pgAfter.xactRollback - pgBefore.xactRollback,
        blksRead: pgAfter.blksRead - pgBefore.blksRead,
        blksHit: pgAfter.blksHit - pgBefore.blksHit,
        deadlocks: pgAfter.deadlocks - pgBefore.deadlocks,
        cacheHitRatioPct:
          pgAfter.blksHit - pgBefore.blksHit + (pgAfter.blksRead - pgBefore.blksRead) > 0
            ? round2(((pgAfter.blksHit - pgBefore.blksHit) / (pgAfter.blksHit - pgBefore.blksHit + (pgAfter.blksRead - pgBefore.blksRead))) * 100)
            : null,
      }
    : null;

  const redisDelta = redisBefore && redisAfter
    ? {
        commandsProcessed: redisAfter.totalCommandsProcessed - redisBefore.totalCommandsProcessed,
        keyspaceHits: redisAfter.keyspaceHits - redisBefore.keyspaceHits,
        keyspaceMisses: redisAfter.keyspaceMisses - redisBefore.keyspaceMisses,
      }
    : null;

  const totalHttpRequests = totalHoldAttempts + totalReleaseAttempts + totalConfirmAttempts;
  const totalUnexpectedErrors = outcomes.holdUnexpectedError.length + outcomes.releaseError.length + outcomes.confirmUnexpectedError.length;

  return {
    scenario,
    strategy,
    vus,
    configuredDurationSeconds: durationSeconds,
    actualDurationSeconds: round2(actualDurationS),
    targetOfferedHoldRps: round2(vus * targetRpsPerWorker),
    achievedHoldRps: round2(totalHoldAttempts / actualDurationS),
    achievedTotalHttpRps: round2(totalHttpRequests / actualDurationS),
    completedBookings,
    completedBookingsPerSec: round2(completedBookings / actualDurationS),
    counts: {
      offeredCycles: offeredOps,
      holdAttempts: totalHoldAttempts,
      holdAccepted201: outcomes.holdAccepted.length,
      holdConflict409: outcomes.holdConflict.length,
      holdRateLimited429: outcomes.holdRateLimited.length,
      holdUnexpectedErrors: outcomes.holdUnexpectedError.length,
      releaseAttempts: totalReleaseAttempts,
      releaseOk200: outcomes.releaseOk.length,
      releaseErrors: outcomes.releaseError.length,
      confirmAttempts: totalConfirmAttempts,
      confirmAccepted200: outcomes.confirmAccepted.length,
      confirmReplayed200: outcomes.confirmReplayed.length,
      confirmUnexpectedErrors: outcomes.confirmUnexpectedError.length,
      totalUnexpectedErrors,
    },
    errorBreakdown: errorCounts,
    latencyMs: {
      allHolds: summarize(allOps),
      holdAccepted201: summarize(outcomes.holdAccepted),
      holdConflict409: summarize(outcomes.holdConflict),
      releaseOk200: summarize(outcomes.releaseOk),
      confirmAccepted200: summarize(outcomes.confirmAccepted),
    },
    telemetry: collectTelemetry
      ? {
          services: serviceSummary,
          jvmHeapUsedMiBMax: heapUsed.length ? Math.max(...heapUsed) : null,
          hikariActiveMax: hikariActive.length ? Math.max(...hikariActive) : null,
          hikariPendingMax: hikariPending.length ? Math.max(...hikariPending) : null,
          postgresDelta: pgDelta,
          redisDelta,
        }
      : null,
  };
}

async function main() {
  assertSafeTarget(BASE_URL);
  const startedAt = new Date().toISOString();
  const adminToken = await loginAdmin();
  const overviewRes = await fetchWithTimeout(`${BASE_URL}/api/stats/overview`);
  if (!overviewRes.ok) throw new Error(`Overview HTTP ${overviewRes.status}`);
  const overview = await overviewRes.json();

  console.log(`Target=${BASE_URL} virtualThreads=${overview.virtualThreadsEnabled} strategies=${STRATEGIES.join(',')} scenarios=${SCENARIOS.join(',')} steps=${CONCURRENCY_STEPS.join(',')}`);

  // Warmup once per strategy on a disposable event (excluded from measured output).
  if (WARMUP_SECONDS > 0) {
    console.log(`Warmup: ${WARMUP_SECONDS}s per strategy (excluded from measured rows)...`);
    const warmEv = await createDisposableEvent(adminToken, `warmup-${Date.now()}`);
    const warmPools = [{
      eventId: warmEv.eventId,
      hotSeatIds: warmEv.seatIds.slice(0, 10),
      reusableSeatIds: warmEv.seatIds.slice(10, 260),
      bookableSeatIds: warmEv.seatIds.slice(260),
    }];
    for (const strategy of STRATEGIES) {
      await runPhase({
        scenario: 'SUSTAINED_MIXED',
        strategy,
        vus: 4,
        durationSeconds: WARMUP_SECONDS,
        targetRpsPerWorker: 2,
        pools: warmPools,
        adminToken,
        collectTelemetry: false,
        telemetryRows: null,
        runTag: `warm-${strategy}-${Date.now()}`,
      });
    }
  }

  const results = [];
  const telemetryRows = [];

  for (const scenario of SCENARIOS) {
    const durationSeconds = scenario === 'SUSTAINED_MIXED' ? MIXED_DURATION_SECONDS : HOT_DURATION_SECONDS;
    const targetRpsPerWorker = scenario === 'SUSTAINED_MIXED' ? MIXED_TARGET_RPS_PER_WORKER : HOT_TARGET_RPS_PER_WORKER;
    for (const vus of CONCURRENCY_STEPS) {
      for (const strategy of STRATEGIES) {
        console.log(`\nRunning [${scenario}] strategy=${strategy} vus=${vus} duration=${durationSeconds}s...`);
        // Create 2 fresh disposable 480-seat events (960 total seats) for SUSTAINED_MIXED, 1 for HOT_SEAT.
        const ev1 = await createDisposableEvent(adminToken, `${scenario}-${strategy}-v${vus}-a-${Date.now()}`);
        const pools = [
          {
            eventId: ev1.eventId,
            hotSeatIds: ev1.seatIds.slice(0, 10),
            reusableSeatIds: ev1.seatIds.slice(10, 180),
            bookableSeatIds: ev1.seatIds.slice(180), // 300 bookable
          },
        ];
        if (scenario === 'SUSTAINED_MIXED') {
          const ev2 = await createDisposableEvent(adminToken, `${scenario}-${strategy}-v${vus}-b-${Date.now()}`);
          pools.push({
            eventId: ev2.eventId,
            hotSeatIds: ev2.seatIds.slice(0, 10),
            reusableSeatIds: ev2.seatIds.slice(10, 180),
            bookableSeatIds: ev2.seatIds.slice(180), // 300 bookable -> 600 total
          });
        }

        const runResult = await runPhase({
          scenario,
          strategy,
          vus,
          durationSeconds,
          targetRpsPerWorker,
          pools,
          adminToken,
          collectTelemetry: true,
          telemetryRows,
          runTag: `${scenario}-${strategy}-${vus}-${Date.now()}`,
        });

        // Drain outbox & verify DB invariants across all disposable events in this run.
        let totalOversold = 0;
        let totalConfirmed = 0;
        let totalTickets = 0;
        let totalPendingOutbox = 0;
        let totalBookedSeats = 0;
        for (const p of pools) {
          const m = await waitOutboxDrain(p.eventId, 15000);
          totalOversold += m.oversoldSeats;
          totalConfirmed += m.confirmedReservations;
          totalTickets += m.ticketsIssued;
          totalPendingOutbox += m.pendingOutboxEvents;
          totalBookedSeats += m.bookedSeats;
        }

        const invariants = {
          zeroOversold: totalOversold === 0,
          zeroUnexpectedErrors: runResult.counts.totalUnexpectedErrors === 0,
          exactTicketsIssued: totalTickets === totalConfirmed && totalPendingOutbox === 0,
          bookingsMatchConfirmed: totalConfirmed === runResult.completedBookings,
          hotSeatSingleWinner: scenario !== 'SUSTAINED_HOT_SEAT' || runResult.counts.holdAccepted201 === 1,
        };
        const full = {
          ...runResult,
          postRunMetrics: { totalOversold, totalConfirmed, totalTickets, totalPendingOutbox, totalBookedSeats },
          invariants,
          allInvariantsPassed: Object.values(invariants).every(Boolean),
        };
        results.push(full);

        console.log(
          `  -> achievedHoldRps=${full.achievedHoldRps} totalHttpRps=${full.achievedTotalHttpRps} ` +
          `hold201=${full.counts.holdAccepted201} hold409=${full.counts.holdConflict409} ` +
          `429=${full.counts.holdRateLimited429} err=${full.counts.totalUnexpectedErrors} ` +
          `booked=${full.completedBookings} (${full.completedBookingsPerSec}/s) ` +
          `p50=${full.latencyMs.allHolds.p50}ms p95=${full.latencyMs.allHolds.p95}ms p99=${full.latencyMs.allHolds.p99}ms ` +
          `oversold=${totalOversold} pass=${full.allInvariantsPassed}`,
        );
        // Brief cooldown between runs so GC/connections settle cleanly.
        await sleep(2000);
      }
    }
  }

  const report = {
    schemaVersion: 1,
    runner: 'node-http-sustained (loadtest/run-sustained-benchmark.mjs)',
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
      virtualThreadsEnabled: overview.virtualThreadsEnabled,
      holdTtlSeconds: overview.holdTtlSeconds,
      telemetryContainers: TELEMETRY_CONTAINERS,
      pgContainer: PG_CONTAINER || null,
      redisContainer: REDIS_CONTAINER || null,
    },
    config: {
      scenarios: SCENARIOS,
      strategies: STRATEGIES,
      concurrencySteps: CONCURRENCY_STEPS,
      warmupSecondsPerStrategy: WARMUP_SECONDS,
      mixedDurationSeconds: MIXED_DURATION_SECONDS,
      hotDurationSeconds: HOT_DURATION_SECONDS,
      mixedTargetRpsPerWorker: MIXED_TARGET_RPS_PER_WORKER,
      hotTargetRpsPerWorker: HOT_TARGET_RPS_PER_WORKER,
      thinkTimeMs: THINK_TIME_MS,
      mixWeights: '65% hold+release / 25% hot-window (10 seats) / 10% completed simulated booking (cap 600 bookable seats per run)',
    },
    summary: {
      totalRuns: results.length,
      allInvariantsPassed: results.every((r) => r.allInvariantsPassed),
      totalOversoldSeats: results.reduce((a, r) => a + r.postRunMetrics.totalOversold, 0),
      totalUnexpectedErrors: results.reduce((a, r) => a + r.counts.totalUnexpectedErrors, 0),
    },
    results,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const stamp = startedAt.replace(/[:.]/g, '-');
  const jsonPath = path.join(OUT_DIR, `sustained-${stamp}.json`);
  const csvPath = path.join(OUT_DIR, `sustained-${stamp}.csv`);
  const telCsvPath = path.join(OUT_DIR, `sustained-${stamp}-telemetry.csv`);
  const mdPath = path.join(OUT_DIR, `sustained-${stamp}.md`);

  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));

  const csvHeader = [
    'scenario', 'strategy', 'vus', 'duration_s', 'offered_hold_rps', 'achieved_hold_rps', 'achieved_total_http_rps',
    'hold_201', 'hold_409', 'hold_429', 'hold_err', 'release_200', 'release_err',
    'completed_bookings', 'bookings_per_s', 'confirm_err',
    'hold_all_p50_ms', 'hold_all_p95_ms', 'hold_all_p99_ms',
    'hold_201_p95_ms', 'hold_409_p95_ms', 'confirm_p95_ms',
    'hikari_active_max', 'hikari_pending_max', 'jvm_heap_max_mb',
    'pg_xact_commit', 'pg_cache_hit_pct', 'pg_deadlocks',
    'redis_cmds_delta', 'oversold', 'tickets_issued', 'all_invariants_passed',
  ];
  const csvLines = [csvHeader.join(',')];
  for (const r of results) {
    csvLines.push([
      r.scenario, r.strategy, r.vus, r.actualDurationSeconds, r.targetOfferedHoldRps, r.achievedHoldRps, r.achievedTotalHttpRps,
      r.counts.holdAccepted201, r.counts.holdConflict409, r.counts.holdRateLimited429, r.counts.holdUnexpectedErrors,
      r.counts.releaseOk200, r.counts.releaseErrors,
      r.completedBookings, r.completedBookingsPerSec, r.counts.confirmUnexpectedErrors,
      r.latencyMs.allHolds.p50, r.latencyMs.allHolds.p95, r.latencyMs.allHolds.p99,
      r.latencyMs.holdAccepted201.p95, r.latencyMs.holdConflict409.p95, r.latencyMs.confirmAccepted200.p95,
      r.telemetry?.hikariActiveMax, r.telemetry?.hikariPendingMax, r.telemetry?.jvmHeapUsedMiBMax,
      r.telemetry?.postgresDelta?.xactCommit, r.telemetry?.postgresDelta?.cacheHitRatioPct, r.telemetry?.postgresDelta?.deadlocks,
      r.telemetry?.redisDelta?.commandsProcessed, r.postRunMetrics.totalOversold, r.postRunMetrics.totalTickets, r.allInvariantsPassed,
    ].map(csvEscape).join(','));
  }
  fs.writeFileSync(csvPath, `${csvLines.join('\n')}\n`);

  const telHeader = ['timestamp', 'scenario', 'strategy', 'vus', 'hikari_active', 'hikari_pending', 'hikari_max', 'heap_used_mb', 'redis_up', 'redis_ping_ms', 'pending_outbox', 'services_json'];
  const telLines = [telHeader.join(',')];
  for (const row of telemetryRows) {
    telLines.push([
      row.timestamp, row.scenario, row.strategy, row.vus, row.hikariActive, row.hikariPending, row.hikariMax,
      row.heapUsedMb, row.redisUp, row.redisPingMs, row.pendingOutbox, row.servicesJson,
    ].map(csvEscape).join(','));
  }
  fs.writeFileSync(telCsvPath, `${telLines.join('\n')}\n`);

  const mdRows = results.map((r) =>
    `| \`${r.scenario}\` | \`${r.strategy}\` | ${r.vus} | ${r.actualDurationSeconds}s | ${r.targetOfferedHoldRps} / ${r.achievedHoldRps} | ${r.achievedTotalHttpRps} | ${r.counts.holdAccepted201} / ${r.counts.holdConflict409} / ${r.counts.totalUnexpectedErrors} | ${r.completedBookings} (${r.completedBookingsPerSec}/s) | ${r.latencyMs.allHolds.p50 ?? '—'} / ${r.latencyMs.allHolds.p95 ?? '—'} / ${r.latencyMs.allHolds.p99 ?? '—'} | ${r.postRunMetrics.totalOversold} |`,
  );
  const md = [
    '# Rush Phase F — Sustained Performance Benchmark Report',
    '',
    `- **Completed (UTC):** ${report.completedAt}`,
    `- **Host:** ${report.environment.platform} ${report.environment.release} (${report.environment.arch}), ${report.environment.logicalCpus} logical CPUs, ${report.environment.totalMemoryGiB} GiB RAM, Node ${report.environment.nodeVersion}`,
    `- **Target:** \`${BASE_URL}\` (virtual threads: \`${overview.virtualThreadsEnabled}\`, isolated containers)`,
    `- **All invariants passed:** \`${report.summary.allInvariantsPassed}\` (${report.summary.totalRuns} runs, oversold: \`${report.summary.totalOversoldSeats}\`, unexpected errors: \`${report.summary.totalUnexpectedErrors}\`)`,
    '',
    '| Scenario | Strategy | VUs | Duration | Offered / Achieved Hold RPS | Total HTTP RPS | Hold 201 / 409 / Err | Completed Bookings | Hold P50 / P95 / P99 (ms) | Oversold |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...mdRows,
    '',
    '_Measured on an isolated single-host local Docker stack over loopback. Not a production capacity claim. Burst results remain separate in docs/BENCHMARKS.md._',
  ].join('\n');
  fs.writeFileSync(mdPath, `${md}\n`);

  console.log(`\nSaved JSON: ${jsonPath}`);
  console.log(`Saved CSV:  ${csvPath}`);
  console.log(`Saved Tel:  ${telCsvPath}`);
  console.log(`Saved MD:   ${mdPath}`);

  if (!report.summary.allInvariantsPassed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
