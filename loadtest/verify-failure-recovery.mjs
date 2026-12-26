#!/usr/bin/env node
/**
 * Real multi-container Docker failure recovery verification runner for Rush (Phase F).
 *
 * Uses ONLY uniquely named isolated containers (`rush-phasef-*`) and network (`rush-phasef-net`)
 * bound to loopback ports (`15434`, `16380`, `18081`, `18082`). NEVER touches existing demo
 * containers (`rush-frontend`, `rush-backend`, `rush-postgres`, `rush-redis`, etc.) or volumes.
 *
 * Scenarios verified against real PostgreSQL 17, Redis 7, and backend JVM containers:
 *   1. Redis stop/start outage & recovery (strict mode: fail-closed 503 + AOF queue survival)
 *   2. Redis stop/start outage & recovery (degraded mode: REDIS_GATE_POSTGRES fails open to PG, 0 oversell)
 *   3. Real backend process SIGKILL (`docker kill`) at a controlled durable post-commit boundary
 *      (RUSH_OUTBOX_ENABLED=false -> PENDING outbox row -> SIGKILL -> replacement container drains outbox)
 *   4. Concurrent & replayed duplicate HMAC-SHA256 signed webhooks (same key + different key/same providerId
 *      + tampered signature + expired timestamp + conflicting payload)
 *   5. Real expired-hold recovery (10s TTL + 1s reaper + Redis gate cleanup + late-payment refund saga)
 *
 * No unsafe publicly accessible fault endpoints are used or added.
 * Outputs redacted JSON + Markdown summary (never writes secrets or bearer tokens).
 */
import { execFileSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';

const NETWORK = 'rush-phasef-net';
const PG_CONTAINER = 'rush-phasef-pg';
const REDIS_CONTAINER = 'rush-phasef-redis';
const BACKEND_STRICT_A = 'rush-phasef-backend-strict-a';
const BACKEND_STRICT_B = 'rush-phasef-backend-strict-b';
const BACKEND_DEV = 'rush-phasef-backend-dev';
const BACKEND_IMAGE = process.env.RUSH_PHASEF_BACKEND_IMAGE || 'rush-backend:phasef';
const PG_IMAGE = 'postgres:17-alpine';
const REDIS_IMAGE = 'redis:7-alpine';

const PG_PORT = 15434;
const REDIS_PORT = 16380;
const STRICT_PORT = 18082;
const DEV_PORT = 18081;
const STRICT_BASE = `http://127.0.0.1:${STRICT_PORT}`;
const DEV_BASE = `http://127.0.0.1:${DEV_PORT}`;

const EVENT_ID = '11111111-1111-1111-1111-111111111111';
const OUT_DIR = process.env.RUSH_PHASEF_OUT_DIR || path.resolve('loadtest/results');

// Ephemeral runtime-only synthetic secrets (never logged or written to disk).
const PG_PASS = crypto.randomBytes(24).toString('hex');
const ADMISSION_SECRET = crypto.randomBytes(32).toString('hex');
const SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const WEBHOOK_SECRET = crypto.randomBytes(32).toString('hex');
const ADMIN_PASS = `PhaseF#${crypto.randomBytes(12).toString('hex')}`;
const USER_PASS = `PhaseF#${crypto.randomBytes(12).toString('hex')}`;

const createdContainers = [];
let createdNetwork = false;

function docker(args, { allowFail = false, timeout = 30000 } = {}) {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout,
    }).trim();
  } catch (err) {
    if (allowFail) return '';
    const stderr = err.stderr ? String(err.stderr).trim() : '';
    throw new Error(`docker ${args.join(' ')} failed: ${stderr || err.message}`);
  }
}

function assertPhaseFName(name) {
  if (!name.startsWith('rush-phasef-')) {
    throw new Error(`Safety violation: refusing to mutate non-phasef resource '${name}'`);
  }
}

function removeContainer(name) {
  assertPhaseFName(name);
  docker(['rm', '-f', name], { allowFail: true, timeout: 15000 });
}

function psqlScalar(sql) {
  return docker([
    'exec', PG_CONTAINER, 'psql', '-U', 'rush_phasef', '-d', 'rush_phasef',
    '-tAc', sql,
  ]);
}

function redisCli(...args) {
  return docker(['exec', REDIS_CONTAINER, 'redis-cli', ...args], { allowFail: true });
}

function signWebhook(timestampEpochSeconds, rawBody) {
  const mac = crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(`${timestampEpochSeconds}.${rawBody}`)
    .digest('hex');
  return `t=${timestampEpochSeconds},v1=${mac}`;
}

async function fetchJson(url, opts = {}, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, json, text, elapsedMs: Math.round((performance.now() - t0) * 100) / 100 };
  } catch (err) {
    return { status: 0, error: err?.name === 'AbortError' ? 'timeout' : String(err.message), elapsedMs: Math.round((performance.now() - t0) * 100) / 100 };
  } finally {
    clearTimeout(timer);
  }
}

async function waitForHealth(baseUrl, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await fetchJson(`${baseUrl}/actuator/health/readiness`, {}, 3000);
    if (r.status === 200 && r.json?.status === 'UP') return;
    await sleep(400);
  }
  throw new Error(`Timed out waiting for readiness UP at ${baseUrl}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function startBackendContainer({ name, hostPort, strict, outboxEnabled, outboxIntervalMs = 500, holdTtlSeconds = 60, reaperIntervalMs = 1000, holdStrategy = 'REDIS_GATE_POSTGRES', redisTimeout = '750ms' }) {
  assertPhaseFName(name);
  removeContainer(name);
  const args = [
    'run', '-d', '--name', name,
    '--network', NETWORK,
    '-p', `127.0.0.1:${hostPort}:8080`,
    '-e', `DATABASE_URL=jdbc:postgresql://${PG_CONTAINER}:5432/rush_phasef`,
    '-e', 'POSTGRES_USER=rush_phasef',
    '-e', `POSTGRES_PASSWORD=${PG_PASS}`,
    '-e', `REDIS_HOST=${REDIS_CONTAINER}`,
    '-e', 'REDIS_PORT=6379',
    '-e', `SPRING_DATA_REDIS_TIMEOUT=${redisTimeout}`,
    '-e', `RUSH_OUTBOX_ENABLED=${outboxEnabled}`,
    '-e', `RUSH_OUTBOX_INTERVAL_MS=${outboxIntervalMs}`,
    '-e', `RUSH_HOLD_TTL_SECONDS=${holdTtlSeconds}`,
    '-e', `RUSH_REAPER_INTERVAL_MS=${reaperIntervalMs}`,
    '-e', `RUSH_HOLD_STRATEGY=${holdStrategy}`,
    '-e', 'RUSH_QUEUE_AUTO_PROMOTE=false',
  ];
  if (strict) {
    args.push(
      '-e', 'SPRING_PROFILES_ACTIVE=prod',
      '-e', `RUSH_ADMISSION_SECRET=${ADMISSION_SECRET}`,
      '-e', `RUSH_SESSION_SECRET=${SESSION_SECRET}`,
      '-e', `RUSH_WEBHOOK_SECRET=${WEBHOOK_SECRET}`,
      '-e', 'RUSH_CORS_ORIGINS=https://phasef.local',
      '-e', 'RUSH_COOKIE_SECURE=true',
    );
  } else {
    args.push(
      '-e', `RUSH_ADMISSION_SECRET=${ADMISSION_SECRET}`,
      '-e', 'RUSH_ENFORCE_AUTH=false',
      '-e', 'RUSH_ADMISSION_ENFORCE=false',
      '-e', 'RUSH_ENFORCE_WEBHOOK_SIGNATURE=false',
      '-e', 'RUSH_RATE_LIMIT_FAIL_CLOSED=false',
      '-e', 'RUSH_CHAOS_ENABLED=false',
      '-e', 'RUSH_SEED_DEMO_USERS=true',
    );
  }
  args.push(BACKEND_IMAGE);
  docker(args);
  createdContainers.push(name);
}

async function registerAndLogin(baseUrl, email, displayName, password, makeAdmin = false) {
  const reg = await fetchJson(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, displayName, password }),
  });
  assert(reg.status === 201, `register ${email} expected 201, got ${reg.status}`);
  if (makeAdmin) {
    psqlScalar(`UPDATE users SET role = 'ADMIN' WHERE email = '${email}';`);
    const login = await fetchJson(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    assert(login.status === 200 && login.json?.token, `admin login failed: ${login.status}`);
    return login.json.token;
  }
  return reg.json.token;
}

async function admitUser(baseUrl, userEmail, userToken, adminToken) {
  const j = await fetchJson(`${baseUrl}/api/events/${EVENT_ID}/queue/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userToken}` },
    body: JSON.stringify({ userId: userEmail }),
  });
  assert(j.status === 200, `queue join expected 200, got ${j.status} (${j.text})`);

  const p = await fetchJson(`${baseUrl}/api/events/${EVENT_ID}/queue/promote?count=10`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(p.status === 200, `queue promote expected 200, got ${p.status}`);

  const st = await fetchJson(`${baseUrl}/api/events/${EVENT_ID}/queue/status?userId=${encodeURIComponent(userEmail)}`, {
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert(st.status === 200 && st.json?.admissionToken, `queue status missing admissionToken: ${st.status}`);
  return st.json.admissionToken;
}

async function main() {
  const startedAt = new Date().toISOString();
  const report = {
    schemaVersion: 1,
    suite: 'phasef-docker-failure-recovery',
    startedAt,
    completedAt: null,
    environment: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      logicalCpus: os.cpus().length,
      totalMemoryGiB: Math.round((os.totalmem() / 1024 ** 3) * 100) / 100,
      nodeVersion: process.version,
      backendImage: BACKEND_IMAGE,
      postgresImage: PG_IMAGE,
      redisImage: REDIS_IMAGE,
      isolatedNetwork: NETWORK,
      loopbackPorts: { pg: PG_PORT, redis: REDIS_PORT, strictBackend: STRICT_PORT, devBackend: DEV_PORT },
    },
    scenarios: {},
    allPassed: false,
  };

  try {
    // Safety pre-check: ensure no stale phasef containers exist from an interrupted run.
    for (const c of [BACKEND_STRICT_A, BACKEND_STRICT_B, BACKEND_DEV, REDIS_CONTAINER, PG_CONTAINER]) {
      removeContainer(c);
    }
    docker(['network', 'rm', NETWORK], { allowFail: true });

    console.log('1) Starting isolated Phase F network, PostgreSQL 17, and Redis 7 (AOF enabled)...');
    docker(['network', 'create', NETWORK]);
    createdNetwork = true;

    docker([
      'run', '-d', '--name', PG_CONTAINER,
      '--network', NETWORK,
      '-p', `127.0.0.1:${PG_PORT}:5432`,
      '-e', 'POSTGRES_DB=rush_phasef',
      '-e', 'POSTGRES_USER=rush_phasef',
      '-e', `POSTGRES_PASSWORD=${PG_PASS}`,
      PG_IMAGE,
      'postgres', '-c', 'max_connections=100',
    ]);
    createdContainers.push(PG_CONTAINER);

    docker([
      'run', '-d', '--name', REDIS_CONTAINER,
      '--network', NETWORK,
      '-p', `127.0.0.1:${REDIS_PORT}:6379`,
      REDIS_IMAGE,
      'redis-server', '--appendonly', 'yes', '--maxmemory', '128mb', '--maxmemory-policy', 'noeviction',
    ]);
    createdContainers.push(REDIS_CONTAINER);

    // Wait for PG & Redis readiness
    for (let i = 0; i < 40; i++) {
      const pgReady = docker(['exec', PG_CONTAINER, 'pg_isready', '-U', 'rush_phasef', '-d', 'rush_phasef'], { allowFail: true });
      const rdReady = redisCli('ping');
      if (pgReady.includes('accepting connections') && rdReady === 'PONG') break;
      await sleep(300);
    }

    // -------------------------------------------------------------------------
    // SCENARIO 1 & 3 & 4 & 5: Strict prod backend A (outbox DISABLED initially)
    // -------------------------------------------------------------------------
    console.log('2) Starting strict prod backend A (RUSH_OUTBOX_ENABLED=false, RUSH_HOLD_TTL_SECONDS=10)...');
    startBackendContainer({
      name: BACKEND_STRICT_A,
      hostPort: STRICT_PORT,
      strict: true,
      outboxEnabled: false,
      holdTtlSeconds: 10,
      reaperIntervalMs: 1000,
    });
    await waitForHealth(STRICT_BASE);

    // Verify prod posture via public overview
    const overview = await fetchJson(`${STRICT_BASE}/api/stats/overview`);
    assert(overview.status === 200, 'overview 200');
    assert(overview.json.enforceAuth === true && overview.json.admissionEnforced === true
      && overview.json.webhookSignatureEnforced === true && overview.json.chaosEnabled === false
      && overview.json.demoUsersSeeded === false, 'strict prod posture flags');

    const adminEmail = 'pf-admin@phasef.local';
    const userAEmail = 'pf-usera@phasef.local';
    const userBEmail = 'pf-userb@phasef.local';
    const adminToken = await registerAndLogin(STRICT_BASE, adminEmail, 'PF Admin', ADMIN_PASS, true);
    const userAToken = await registerAndLogin(STRICT_BASE, userAEmail, 'PF User A', USER_PASS, false);
    const userBToken = await registerAndLogin(STRICT_BASE, userBEmail, 'PF User B', USER_PASS, false);

    // Join waiting room BEFORE Redis outage to test AOF survival across stop/start.
    const aofJoin = await fetchJson(`${STRICT_BASE}/api/events/${EVENT_ID}/queue/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAToken}` },
      body: JSON.stringify({ userId: userAEmail }),
    });
    assert(aofJoin.status === 200 && aofJoin.json.status === 'WAITING', 'pre-outage queue join');
    redisCli('BGSAVE');

    // --- SCENARIO 1: Redis stop/start outage (STRICT fail-closed) ---
    console.log('3) Scenario 1: Stopping Redis (strict fail-closed outage)...');
    const s1StopAt = performance.now();
    docker(['stop', '-t', '1', REDIS_CONTAINER]);

    const healthDuringOutage = await fetchJson(`${STRICT_BASE}/actuator/health`);
    const loginOutage = await fetchJson(`${STRICT_BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: userAEmail, password: USER_PASS }),
    });
    const meOutage = await fetchJson(`${STRICT_BASE}/api/auth/me`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    const queueOutage = await fetchJson(`${STRICT_BASE}/api/events/${EVENT_ID}/queue/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAToken}` },
      body: JSON.stringify({ userId: userAEmail }),
    });
    const queueStatsOutage = await fetchJson(`${STRICT_BASE}/api/events/${EVENT_ID}/queue/stats`);

    assert(loginOutage.status === 503 && loginOutage.json?.code === 'RATE_LIMIT_UNAVAILABLE',
      `expected login 503 RATE_LIMIT_UNAVAILABLE, got ${loginOutage.status} ${loginOutage.text}`);
    assert(meOutage.status === 503 && meOutage.json?.code === 'AUTH_REVOCATION_UNAVAILABLE',
      `expected me 503 AUTH_REVOCATION_UNAVAILABLE, got ${meOutage.status} ${meOutage.text}`);
    assert(queueOutage.status === 503 && queueOutage.json?.code === 'AUTH_REVOCATION_UNAVAILABLE',
      `expected authenticated queue join 503 AUTH_REVOCATION_UNAVAILABLE, got ${queueOutage.status} ${queueOutage.text}`);
    assert(queueStatsOutage.status === 503 && queueStatsOutage.json?.code === 'QUEUE_UNAVAILABLE',
      `expected public queue stats 503 QUEUE_UNAVAILABLE, got ${queueStatsOutage.status} ${queueStatsOutage.text}`);

    const s1RestartStart = performance.now();
    docker(['start', REDIS_CONTAINER]);
    let s1RecoveredAt = null;
    for (let i = 0; i < 60; i++) {
      const check = await fetchJson(`${STRICT_BASE}/api/auth/me`, {
        headers: { Authorization: `Bearer ${userAToken}` },
      }, 3000);
      if (check.status === 200) {
        s1RecoveredAt = performance.now();
        break;
      }
      await sleep(200);
    }
    assert(s1RecoveredAt !== null, 'strict backend did not recover after Redis start');

    const aofCheck = await fetchJson(`${STRICT_BASE}/api/events/${EVENT_ID}/queue/status?userId=${encodeURIComponent(userAEmail)}`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    assert(aofCheck.status === 200 && aofCheck.json?.status === 'WAITING',
      `expected AOF-persisted WAITING entry after Redis restart, got ${aofCheck.status} ${aofCheck.text}`);

    report.scenarios.redisOutageStrict = {
      passed: true,
      mode: 'strict_prod (fail-closed)',
      outageDurationMs: Math.round((s1RecoveredAt - s1StopAt) * 100) / 100,
      observedRecoveryAfterDockerStartMs: Math.round((s1RecoveredAt - s1RestartStart) * 100) / 100,
      actuatorHealthDuringOutage: { httpStatus: healthDuringOutage.status, bodyStatus: healthDuringOutage.json?.status ?? null },
      responsesDuringOutage: {
        login: { httpStatus: loginOutage.status, code: loginOutage.json?.code, elapsedMs: loginOutage.elapsedMs },
        authMe: { httpStatus: meOutage.status, code: meOutage.json?.code, elapsedMs: meOutage.elapsedMs },
        queueJoin: { httpStatus: queueOutage.status, code: queueOutage.json?.code, elapsedMs: queueOutage.elapsedMs },
        queueStats: { httpStatus: queueStatsOutage.status, code: queueStatsOutage.json?.code, elapsedMs: queueStatsOutage.elapsedMs },
      },
      aofQueueEntrySurvivedRestart: aofCheck.json?.status === 'WAITING',
      postRecoveryQueuePosition: aofCheck.json?.position ?? null,
    };

    // --- SCENARIO 3 (Part 1): Create durable in-flight committed checkout with PENDING outbox on Backend A ---
    console.log('4) Scenario 3: Creating durable post-commit PENDING outbox row and SIGKILLing backend A...');
    const seatsRes = await fetchJson(`${STRICT_BASE}/api/events/${EVENT_ID}/seats`);
    assert(seatsRes.status === 200 && seatsRes.json.length >= 4, 'seats loaded');
    const crashSeatId = seatsRes.json[0].id;
    const expireSeatId = seatsRes.json[1].id;
    const lateSeatId = seatsRes.json[2].id;
    const degradedHotSeatId = seatsRes.json[3].id;

    // Admit userA & userB cleanly (note userA already joined above!)
    await fetchJson(`${STRICT_BASE}/api/events/${EVENT_ID}/queue/promote?count=10`, {
      method: 'POST', headers: { Authorization: `Bearer ${adminToken}` },
    });
    const stA = await fetchJson(`${STRICT_BASE}/api/events/${EVENT_ID}/queue/status?userId=${encodeURIComponent(userAEmail)}`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    const admA = stA.json.admissionToken;
    const admB = await admitUser(STRICT_BASE, userBEmail, userBToken, adminToken);

    // Hold crashSeat for User A (note TTL is 10s, so confirm immediately!)
    const crashHold = await fetchJson(`${STRICT_BASE}/api/reservations/holds`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
        'X-Admission-Token': admA,
      },
      body: JSON.stringify({ eventId: EVENT_ID, seatId: crashSeatId, userId: userAEmail, strategy: 'REDIS_GATE_POSTGRES' }),
    });
    assert(crashHold.status === 201, `crash hold 201 expected, got ${crashHold.status} ${crashHold.text}`);

    const crashProviderId = `pf-crash-psp-${crashHold.json.reservationId}`;
    const crashIdemKey = `pf-crash-key-${crashHold.json.reservationId}`;
    const crashWebhookBody = JSON.stringify({
      reservationId: crashHold.json.reservationId,
      holdToken: crashHold.json.holdToken,
      userId: userAEmail,
      providerPaymentId: crashProviderId,
      succeed: true,
      crashAfterCommit: false,
    });
    const crashSig = signWebhook(Math.floor(Date.now() / 1000), crashWebhookBody);
    const crashPay = await fetchJson(`${STRICT_BASE}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': crashIdemKey,
        'X-Rush-Signature': crashSig,
      },
      body: crashWebhookBody,
    });
    assert(crashPay.status === 200 && crashPay.json.reservationStatus === 'CONFIRMED' && crashPay.json.replayed === false,
      `crash webhook expected fresh 200 CONFIRMED, got ${crashPay.status} ${crashPay.text}`);

    // Assert exact durable pre-kill DB boundary directly in PostgreSQL
    const preKillSeat = psqlScalar(`SELECT status FROM seats WHERE id = '${crashSeatId}';`);
    const preKillRes = psqlScalar(`SELECT status FROM reservations WHERE id = '${crashHold.json.reservationId}';`);
    const preKillPay = psqlScalar(`SELECT status FROM payments WHERE provider_payment_id = '${crashProviderId}';`);
    const preKillOutbox = psqlScalar(`SELECT status FROM outbox_events WHERE aggregate_id = '${crashHold.json.reservationId}';`);
    const preKillTickets = Number(psqlScalar(`SELECT COUNT(*) FROM tickets WHERE reservation_id = '${crashHold.json.reservationId}';`));
    assert(preKillSeat === 'BOOKED' && preKillRes === 'CONFIRMED' && preKillPay === 'SUCCEEDED'
      && preKillOutbox === 'PENDING' && preKillTickets === 0,
      `unexpected pre-kill DB state: seat=${preKillSeat} res=${preKillRes} pay=${preKillPay} outbox=${preKillOutbox} tickets=${preKillTickets}`);

    // HARD KILL backend container A (SIGKILL)
    const killAt = performance.now();
    docker(['kill', BACKEND_STRICT_A]);
    removeContainer(BACKEND_STRICT_A);

    // Start replacement container B with outbox ENABLED pointing to the SAME PG + Redis
    const startBAt = performance.now();
    startBackendContainer({
      name: BACKEND_STRICT_B,
      hostPort: STRICT_PORT,
      strict: true,
      outboxEnabled: true,
      outboxIntervalMs: 500,
      holdTtlSeconds: 10,
      reaperIntervalMs: 1000,
    });
    await waitForHealth(STRICT_BASE);
    const readyAt = performance.now();

    // Poll PostgreSQL directly until scheduled OutboxWorker publishes row & issues ticket (no manual trigger!)
    let outboxRecoveredAt = null;
    for (let i = 0; i < 40; i++) {
      const ob = psqlScalar(`SELECT status FROM outbox_events WHERE aggregate_id = '${crashHold.json.reservationId}';`);
      const tk = Number(psqlScalar(`SELECT COUNT(*) FROM tickets WHERE reservation_id = '${crashHold.json.reservationId}';`));
      if (ob === 'PUBLISHED' && tk === 1) {
        outboxRecoveredAt = performance.now();
        break;
      }
      await sleep(250);
    }
    assert(outboxRecoveredAt !== null, 'replacement backend B did not drain PENDING outbox row and issue ticket');

    const ticketsApi = await fetchJson(`${STRICT_BASE}/api/tickets?userId=${encodeURIComponent(userAEmail)}`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    assert(ticketsApi.status === 200 && ticketsApi.json.filter((t) => t.reservationId === crashHold.json.reservationId).length === 1,
      'tickets endpoint must show exact single issued ticket');

    report.scenarios.backendSigkillOutboxRecovery = {
      passed: true,
      boundaryType: 'controlled persisted post-commit boundary (RUSH_OUTBOX_ENABLED=false on container A, then SIGKILL before drain)',
      note: 'Proves durable PostgreSQL commit + replacement-instance scheduled outbox recovery. Does not claim arbitrary kernel panic or storage-corruption resilience.',
      preKillDbState: { seat: preKillSeat, reservation: preKillRes, payment: preKillPay, outbox: preKillOutbox, tickets: preKillTickets },
      replacementReadyFromStartMs: Math.round((readyAt - startBAt) * 100) / 100,
      outboxDrainedFromKillMs: Math.round((outboxRecoveredAt - killAt) * 100) / 100,
      outboxDrainedFromStartMs: Math.round((outboxRecoveredAt - startBAt) * 100) / 100,
      postRecoveryDbState: {
        seat: psqlScalar(`SELECT status FROM seats WHERE id = '${crashSeatId}';`),
        reservation: psqlScalar(`SELECT status FROM reservations WHERE id = '${crashHold.json.reservationId}';`),
        outbox: psqlScalar(`SELECT status FROM outbox_events WHERE aggregate_id = '${crashHold.json.reservationId}';`),
        tickets: Number(psqlScalar(`SELECT COUNT(*) FROM tickets WHERE reservation_id = '${crashHold.json.reservationId}';`)),
        payments: Number(psqlScalar(`SELECT COUNT(*) FROM payments WHERE reservation_id = '${crashHold.json.reservationId}';`)),
      },
    };

    // --- SCENARIO 4: Concurrent & replayed duplicate HMAC-SHA256 signed webhooks ---
    console.log('5) Scenario 4: Concurrent & replayed duplicate signed webhooks...');
    const nowEpoch = Math.floor(Date.now() / 1000);
    const replaySig = signWebhook(nowEpoch, crashWebhookBody);

    const sameKeyReplays = await Promise.all(
      Array.from({ length: 10 }, () =>
        fetchJson(`${STRICT_BASE}/api/payments/webhook`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': crashIdemKey,
            'X-Rush-Signature': replaySig,
          },
          body: crashWebhookBody,
        }),
      ),
    );
    const sameKeyAllReplayed = sameKeyReplays.every((r) => r.status === 200 && r.json?.replayed === true);
    assert(sameKeyAllReplayed, 'all 10 concurrent same-key signed replays must return 200 replayed=true');

    const diffKeyReplays = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        fetchJson(`${STRICT_BASE}/api/payments/webhook`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `pf-diff-key-${i}-${crashHold.json.reservationId}`,
            'X-Rush-Signature': replaySig,
          },
          body: crashWebhookBody,
        }),
      ),
    );
    const diffKeyAllReplayed = diffKeyReplays.every((r) => r.status === 200 && r.json?.replayed === true);
    assert(diffKeyAllReplayed, 'all 5 concurrent different-key same-providerPaymentId signed replays must return 200 replayed=true');

    const tamperedRes = await fetchJson(`${STRICT_BASE}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'pf-tampered',
        'X-Rush-Signature': `t=${nowEpoch},v1=${'0'.repeat(64)}`,
      },
      body: crashWebhookBody,
    });
    const expiredSig = signWebhook(nowEpoch - 600, crashWebhookBody);
    const expiredRes = await fetchJson(`${STRICT_BASE}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'pf-expired',
        'X-Rush-Signature': expiredSig,
      },
      body: crashWebhookBody,
    });
    const conflictBody = JSON.stringify({
      reservationId: crashHold.json.reservationId,
      holdToken: crashHold.json.holdToken,
      userId: userAEmail,
      providerPaymentId: crashProviderId,
      succeed: false,
      failureReason: 'CONFLICT_CHECK',
      crashAfterCommit: false,
    });
    const conflictRes = await fetchJson(`${STRICT_BASE}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `pf-conflict-${crashHold.json.reservationId}`,
        'X-Rush-Signature': signWebhook(nowEpoch, conflictBody),
      },
      body: conflictBody,
    });

    assert(tamperedRes.status === 401 && tamperedRes.json?.code === 'WEBHOOK_SIGNATURE_INVALID', 'tampered signature 401');
    assert(expiredRes.status === 401 && expiredRes.json?.code === 'WEBHOOK_SIGNATURE_EXPIRED', 'expired signature 401');
    assert(conflictRes.status === 422 && conflictRes.json?.code === 'IDEMPOTENCY_KEY_REUSED', 'conflicting payload 422');

    const dupPayments = Number(psqlScalar(`SELECT COUNT(*) FROM payments WHERE reservation_id = '${crashHold.json.reservationId}';`));
    const dupOutbox = Number(psqlScalar(`SELECT COUNT(*) FROM outbox_events WHERE aggregate_id = '${crashHold.json.reservationId}';`));
    const dupTickets = Number(psqlScalar(`SELECT COUNT(*) FROM tickets WHERE reservation_id = '${crashHold.json.reservationId}';`));
    assert(dupPayments === 1 && dupOutbox === 1 && dupTickets === 1,
      `expected 1 payment/outbox/ticket, got ${dupPayments}/${dupOutbox}/${dupTickets}`);

    report.scenarios.signedDuplicateWebhooks = {
      passed: true,
      sameKeyConcurrentReplays: { sent: 10, http200Replayed: sameKeyReplays.filter((r) => r.status === 200 && r.json?.replayed).length },
      differentKeySameProviderIdReplays: { sent: 5, http200Replayed: diffKeyReplays.filter((r) => r.status === 200 && r.json?.replayed).length },
      tamperedSignature: { httpStatus: tamperedRes.status, code: tamperedRes.json?.code },
      expiredTimestamp: { httpStatus: expiredRes.status, code: expiredRes.json?.code },
      conflictingOutcomeReplay: { httpStatus: conflictRes.status, code: conflictRes.json?.code },
      dbInvariants: { payments: dupPayments, outboxEvents: dupOutbox, tickets: dupTickets },
    };

    // --- SCENARIO 5: Real Expired Hold Recovery + Late-Payment Refund Saga ---
    console.log('6) Scenario 5: Expired hold recovery (10s TTL + 1s reaper + Redis gate cleanup + late payment refund)...');
    const expHold = await fetchJson(`${STRICT_BASE}/api/reservations/holds`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
        'X-Admission-Token': admA,
      },
      body: JSON.stringify({ eventId: EVENT_ID, seatId: expireSeatId, userId: userAEmail, strategy: 'REDIS_GATE_POSTGRES' }),
    });
    assert(expHold.status === 201, `exp hold 201, got ${expHold.status}`);
    const gateKey = `rush:seat-gate:${EVENT_ID}:${expireSeatId}`;
    const gateExistsBefore = redisCli('EXISTS', gateKey) === '1';
    assert(gateExistsBefore, 'Redis seat gate key must exist while held');

    const expiresAtMs = Date.parse(expHold.json.expiresAt);
    let reapedAtMs = null;
    for (let i = 0; i < 40; i++) {
      const seatStatus = psqlScalar(`SELECT status FROM seats WHERE id = '${expireSeatId}';`);
      const resStatus = psqlScalar(`SELECT status FROM reservations WHERE id = '${expHold.json.reservationId}';`);
      const gateExistsNow = redisCli('EXISTS', gateKey);
      if (seatStatus === 'AVAILABLE' && resStatus === 'EXPIRED' && gateExistsNow === '0') {
        reapedAtMs = Date.now();
        break;
      }
      await sleep(500);
    }
    assert(reapedAtMs !== null, 'expired hold was not reaped cleanly within 20s');
    const reaperLagMs = Math.max(0, reapedAtMs - expiresAtMs);

    // Late payment after expiry & reacquire by User B
    const lateHoldA = await fetchJson(`${STRICT_BASE}/api/reservations/holds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userAToken}`, 'X-Admission-Token': admA },
      body: JSON.stringify({ eventId: EVENT_ID, seatId: lateSeatId, userId: userAEmail, strategy: 'REDIS_GATE_POSTGRES' }),
    });
    assert(lateHoldA.status === 201, 'lateHoldA 201');
    const lateExpMs = Date.parse(lateHoldA.json.expiresAt);
    const waitMs = Math.max(0, lateExpMs - Date.now() + 1500);
    await sleep(waitMs);

    const holdB = await fetchJson(`${STRICT_BASE}/api/reservations/holds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userBToken}`, 'X-Admission-Token': admB },
      body: JSON.stringify({ eventId: EVENT_ID, seatId: lateSeatId, userId: userBEmail, strategy: 'REDIS_GATE_POSTGRES' }),
    });
    assert(holdB.status === 201, `User B reacquire after expiry failed: ${holdB.status} ${holdB.text}`);

    const lateBodyA = JSON.stringify({
      reservationId: lateHoldA.json.reservationId,
      holdToken: lateHoldA.json.holdToken,
      userId: userAEmail,
      providerPaymentId: `pf-late-a-${lateHoldA.json.reservationId}`,
      succeed: true,
      crashAfterCommit: false,
    });
    const latePayA = await fetchJson(`${STRICT_BASE}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `pf-late-a-${lateHoldA.json.reservationId}`,
        'X-Rush-Signature': signWebhook(Math.floor(Date.now() / 1000), lateBodyA),
      },
      body: lateBodyA,
    });
    assert(latePayA.status === 200 && latePayA.json?.paymentStatus === 'REFUND_REQUIRED',
      `expected REFUND_REQUIRED for late A payment, got ${latePayA.status} ${latePayA.text}`);

    const bodyB = JSON.stringify({
      reservationId: holdB.json.reservationId,
      holdToken: holdB.json.holdToken,
      userId: userBEmail,
      providerPaymentId: `pf-ok-b-${holdB.json.reservationId}`,
      succeed: true,
      crashAfterCommit: false,
    });
    const payB = await fetchJson(`${STRICT_BASE}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `pf-ok-b-${holdB.json.reservationId}`,
        'X-Rush-Signature': signWebhook(Math.floor(Date.now() / 1000), bodyB),
      },
      body: bodyB,
    });
    assert(payB.status === 200 && payB.json?.reservationStatus === 'CONFIRMED', 'User B confirms cleanly');

    // Wait for outbox worker to settle refund + issue User B ticket
    let refundSettled = false;
    for (let i = 0; i < 30; i++) {
      const aPaySt = psqlScalar(`SELECT status FROM payments WHERE id = '${latePayA.json.paymentId}';`);
      const bTk = Number(psqlScalar(`SELECT COUNT(*) FROM tickets WHERE reservation_id = '${holdB.json.reservationId}';`));
      const aTk = Number(psqlScalar(`SELECT COUNT(*) FROM tickets WHERE reservation_id = '${lateHoldA.json.reservationId}';`));
      if (aPaySt === 'REFUNDED' && bTk === 1 && aTk === 0) {
        refundSettled = true;
        break;
      }
      await sleep(300);
    }
    assert(refundSettled, 'late-payment compensating refund saga did not settle cleanly');

    report.scenarios.expiredHoldRecovery = {
      passed: true,
      configuredHoldTtlSeconds: 10,
      configuredReaperIntervalMs: 1000,
      redisGateExistedBeforeExpiry: gateExistsBefore,
      observedReaperLagAfterExpiryMs: reaperLagMs,
      postExpirySeatStatus: psqlScalar(`SELECT status FROM seats WHERE id = '${expireSeatId}';`),
      postExpiryReservationStatus: psqlScalar(`SELECT status FROM reservations WHERE id = '${expHold.json.reservationId}';`),
      redisGateRemovedAfterReap: redisCli('EXISTS', gateKey) === '0',
      latePaymentRace: {
        lateAPaymentInitialStatus: latePayA.json?.paymentStatus,
        lateAPaymentSettledStatus: psqlScalar(`SELECT status FROM payments WHERE id = '${latePayA.json.paymentId}';`),
        lateARefundOutboxStatus: psqlScalar(`SELECT status FROM outbox_events WHERE aggregate_id = '${latePayA.json.paymentId}';`),
        userBReservationStatus: payB.json?.reservationStatus,
        ticketsOnLateSeat: Number(psqlScalar(`SELECT COUNT(*) FROM tickets WHERE seat_id = '${lateSeatId}';`)),
        soleTicketOwnerMatchesUserB: psqlScalar(`SELECT user_id FROM tickets WHERE seat_id = '${lateSeatId}';`) === userBEmail,
      },
    };

    // Stop strict backend B before running Scenario 2 (degraded mode).
    removeContainer(BACKEND_STRICT_B);

    // --- SCENARIO 2: Redis outage in degraded (non-strict) mode ---
    console.log('7) Scenario 2: Stopping Redis (degraded mode: REDIS_GATE_POSTGRES fails open to PG)...');
    startBackendContainer({
      name: BACKEND_DEV,
      hostPort: DEV_PORT,
      strict: false,
      outboxEnabled: true,
      holdTtlSeconds: 60,
      reaperIntervalMs: 2000,
      holdStrategy: 'REDIS_GATE_POSTGRES',
      redisTimeout: '750ms',
    });
    await waitForHealth(DEV_BASE);

    const devLogin = await fetchJson(`${DEV_BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'organizer@rush.local', password: 'organizer123' }),
    });
    assert(devLogin.status === 200, 'dev admin login');
    const devAdminToken = devLogin.json.token;

    docker(['stop', '-t', '1', REDIS_CONTAINER]);
    const degradedSysHealth = await fetchJson(`${DEV_BASE}/api/ops/system`, {
      headers: { Authorization: `Bearer ${devAdminToken}` },
    });
    assert(degradedSysHealth.status === 200 && degradedSysHealth.json?.redisUp === false,
      'ops/system must report redisUp=false during outage');

    const degradedContenders = 20;
    const degradedResponses = await Promise.all(
      Array.from({ length: degradedContenders }, (_, i) =>
        fetchJson(`${DEV_BASE}/api/reservations/holds`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventId: EVENT_ID,
            seatId: degradedHotSeatId,
            userId: `pf-degraded-${i}`,
            strategy: 'REDIS_GATE_POSTGRES',
          }),
        }, 15000),
      ),
    );
    const wins = degradedResponses.filter((r) => r.status === 201).length;
    const conflicts = degradedResponses.filter((r) => r.status === 409).length;
    const unexpected = degradedResponses.filter((r) => r.status !== 201 && r.status !== 409).length;
    const pgHeldCount = Number(psqlScalar(`SELECT COUNT(*) FROM reservations WHERE seat_id = '${degradedHotSeatId}' AND status = 'HELD';`));
    assert(wins === 1 && conflicts === degradedContenders - 1 && unexpected === 0 && pgHeldCount === 1,
      `degraded hot seat expected 1 win / ${degradedContenders - 1} 409 / 0 err, got ${wins}/${conflicts}/${unexpected}, pg=${pgHeldCount}`);

    const s2RestartStart = performance.now();
    docker(['start', REDIS_CONTAINER]);
    let s2RecoveredAt = null;
    for (let i = 0; i < 60; i++) {
      const h = await fetchJson(`${DEV_BASE}/api/ops/system`, {
        headers: { Authorization: `Bearer ${devAdminToken}` },
      }, 3000);
      if (h.status === 200 && h.json?.redisUp === true) {
        s2RecoveredAt = performance.now();
        break;
      }
      await sleep(200);
    }
    assert(s2RecoveredAt !== null, 'dev backend ops/system did not report redisUp=true after Redis restart');

    const totalOversold = Number(psqlScalar(`
      SELECT COUNT(*) FROM (
        SELECT seat_id FROM reservations WHERE event_id = '${EVENT_ID}' AND status = 'CONFIRMED'
        GROUP BY seat_id HAVING COUNT(*) > 1
      ) d;
    `));
    assert(totalOversold === 0, `oversold seats must be 0, got ${totalOversold}`);

    report.scenarios.redisOutageDegraded = {
      passed: true,
      mode: 'non_strict_dev (rateLimitFailClosed=false, REDIS_GATE_POSTGRES fails open to PG)',
      redisUpDuringOutage: degradedSysHealth.json?.redisUp,
      hotSeatContenders: degradedContenders,
      accepted201: wins,
      conflicts409: conflicts,
      unexpectedErrors: unexpected,
      pgHeldReservationsForHotSeat: pgHeldCount,
      observedRecoveryAfterDockerStartMs: Math.round((s2RecoveredAt - s2RestartStart) * 100) / 100,
      totalOversoldSeatsEvent: totalOversold,
    };

    report.allPassed = true;
    report.completedAt = new Date().toISOString();

    fs.mkdirSync(OUT_DIR, { recursive: true });
    const stamp = startedAt.replace(/[:.]/g, '-');
    const jsonPath = path.join(OUT_DIR, `failure-recovery-${stamp}.json`);
    const mdPath = path.join(OUT_DIR, `failure-recovery-${stamp}.md`);
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));

    const md = [
      '# Rush Phase F — Real Container Failure Recovery Evidence',
      '',
      `- **Timestamp (UTC):** ${report.completedAt}`,
      `- **Environment:** ${report.environment.platform} ${report.environment.release} (${report.environment.arch}), ${report.environment.logicalCpus} CPUs, ${report.environment.totalMemoryGiB} GiB RAM, Node ${report.environment.nodeVersion}`,
      `- **Isolated Topology:** Docker network \`${NETWORK}\`, \`${PG_IMAGE}\` (\`127.0.0.1:${PG_PORT}\`), \`${REDIS_IMAGE}\` (\`127.0.0.1:${REDIS_PORT}\`, AOF enabled), \`${BACKEND_IMAGE}\` (\`127.0.0.1:${STRICT_PORT}\` / \`${DEV_PORT}\`)`,
      `- **All Scenarios Passed:** \`${report.allPassed}\``,
      '',
      '| Scenario | Key Result | Observed Timing | DB / Invariant Proof |',
      '|---|---|---|---|',
      `| Redis Outage (Strict fail-closed) | login \`${loginOutage.status} ${loginOutage.json?.code}\`, auth/me \`${meOutage.status} ${meOutage.json?.code}\`, queue/join \`${queueOutage.status} ${queueOutage.json?.code}\`, queue/stats \`${queueStatsOutage.status} ${queueStatsOutage.json?.code}\`; AOF entry survived=\`${aofCheck.json?.status === 'WAITING'}\` | Recovered in \`${report.scenarios.redisOutageStrict.observedRecoveryAfterDockerStartMs} ms\` after \`docker start\` | \`/actuator/health\` returned HTTP \`${healthDuringOutage.status}\` (\`${healthDuringOutage.json?.status ?? 'n/a'}\`) |`,
      `| Redis Outage (Degraded fast-path) | \`${wins}\` won (\`201\`), \`${conflicts}\` conflicts (\`409\`), \`${unexpected}\` unexpected errs under \`REDIS_GATE_POSTGRES\` | Recovered in \`${report.scenarios.redisOutageDegraded.observedRecoveryAfterDockerStartMs} ms\` after \`docker start\` | PG \`HELD\`=\`${pgHeldCount}\`, oversold=\`${totalOversold}\` |`,
      `| Backend SIGKILL at Post-Commit Boundary | Controlled boundary (\`RUSH_OUTBOX_ENABLED=false\` -> \`PENDING\` -> \`docker kill\` -> replacement backend) | Ready in \`${report.scenarios.backendSigkillOutboxRecovery.replacementReadyFromStartMs} ms\`; outbox drained in \`${report.scenarios.backendSigkillOutboxRecovery.outboxDrainedFromStartMs} ms\` from start (\`${report.scenarios.backendSigkillOutboxRecovery.outboxDrainedFromKillMs} ms\` from kill) | Pre-kill tickets=\`0\`, post-recovery outbox=\`PUBLISHED\`, tickets=\`1\`, payments=\`1\` |`,
      `| Concurrent Signed Duplicate Webhooks | Same key \`10/10\` replayed; diff key/same \`providerPaymentId\` \`5/5\` replayed; tampered \`${tamperedRes.status}\`, expired \`${expiredRes.status}\`, conflict \`${conflictRes.status}\` | — | payments=\`${dupPayments}\`, outbox=\`${dupOutbox}\`, tickets=\`${dupTickets}\` |`,
      `| Expired Hold & Late-Payment Refund Saga | Gate existed before expiry=\`${gateExistsBefore}\`, removed after reap=\`${report.scenarios.expiredHoldRecovery.redisGateRemovedAfterReap}\`; late A -> \`REFUND_REQUIRED\` -> \`REFUNDED\` | Reaper lag after expiry=\`${reaperLagMs} ms\` (1s interval) | Seat \`AVAILABLE\`, res \`EXPIRED\`; late-seat tickets=\`1\` (owner=User B) |`,
      '',
      '_Boundary note: Backend SIGKILL recovery used a controlled persisted boundary (`RUSH_OUTBOX_ENABLED=false` on container A). It proves PostgreSQL durability and automatic replacement-worker recovery, not arbitrary kernel panic or storage-corruption resilience._',
    ].join('\n');
    fs.writeFileSync(mdPath, `${md}\n`);

    console.log(`\nALL FAILURE RECOVERY SCENARIOS PASSED.`);
    console.log(`Saved JSON: ${jsonPath}`);
    console.log(`Saved MD:   ${mdPath}`);
  } finally {
    console.log('Cleaning up ONLY exact rush-phasef-* resources...');
    for (const c of [BACKEND_STRICT_A, BACKEND_STRICT_B, BACKEND_DEV, REDIS_CONTAINER, PG_CONTAINER]) {
      removeContainer(c);
    }
    if (createdNetwork) {
      docker(['network', 'rm', NETWORK], { allowFail: true });
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
