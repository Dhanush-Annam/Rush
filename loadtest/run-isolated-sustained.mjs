#!/usr/bin/env node
/**
 * One-command isolated launcher for Rush sustained performance benchmarks (Phase F).
 *
 * Spins up uniquely named loopback-only containers (`rush-phasef-bench-*`), invokes
 * `loadtest/run-sustained-benchmark.mjs` sequentially with container stats + PG/Redis
 * telemetry wired in, and removes ONLY its exact created resources in `finally`.
 * Never touches existing demo containers, volumes, or default ports (3000/8080/5433/6379).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as path from 'node:path';

const NETWORK = 'rush-phasef-bench-net';
const PG_CONTAINER = 'rush-phasef-bench-pg';
const REDIS_CONTAINER = 'rush-phasef-bench-redis';
const BACKEND_CONTAINER = 'rush-phasef-bench-backend';
const BACKEND_IMAGE = process.env.RUSH_PHASEF_BACKEND_IMAGE || 'rush-backend:phasef';

const PG_PORT = 15435;
const REDIS_PORT = 16381;
const BACKEND_PORT = 18083;
const BASE_URL = `http://127.0.0.1:${BACKEND_PORT}`;
const PG_PASS = crypto.randomBytes(24).toString('hex');
const ADMISSION_SECRET = crypto.randomBytes(32).toString('hex');

let createdNet = false;

function docker(args, allowFail = false) {
  try {
    return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }).trim();
  } catch (err) {
    if (allowFail) return '';
    throw new Error(`docker ${args.join(' ')} failed: ${String(err.stderr || err.message).trim()}`);
  }
}

function cleanup() {
  for (const name of [BACKEND_CONTAINER, REDIS_CONTAINER, PG_CONTAINER]) {
    if (name.startsWith('rush-phasef-bench-')) {
      docker(['rm', '-f', name], true);
    }
  }
  if (createdNet) {
    docker(['network', 'rm', NETWORK], true);
  }
}

async function waitReady(timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/actuator/health/readiness`);
      if (res.ok) {
        const j = await res.json();
        if (j?.status === 'UP') return;
      }
    } catch {
      // ignore until ready
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${BASE_URL}/actuator/health/readiness`);
}

async function main() {
  cleanup();
  try {
    console.log('Starting isolated sustained benchmark stack (rush-phasef-bench-*)...');
    docker(['network', 'create', NETWORK]);
    createdNet = true;

    docker([
      'run', '-d', '--name', PG_CONTAINER,
      '--network', NETWORK,
      '-p', `127.0.0.1:${PG_PORT}:5432`,
      '-e', 'POSTGRES_DB=rush_phasef',
      '-e', 'POSTGRES_USER=rush_phasef',
      '-e', `POSTGRES_PASSWORD=${PG_PASS}`,
      'postgres:17-alpine',
      'postgres', '-c', 'max_connections=150', '-c', 'shared_buffers=256MB',
    ]);

    docker([
      'run', '-d', '--name', REDIS_CONTAINER,
      '--network', NETWORK,
      '-p', `127.0.0.1:${REDIS_PORT}:6379`,
      'redis:7-alpine',
      'redis-server', '--appendonly', 'yes', '--maxmemory', '256mb', '--maxmemory-policy', 'noeviction',
    ]);

    for (let i = 0; i < 40; i++) {
      const pg = docker(['exec', PG_CONTAINER, 'pg_isready', '-U', 'rush_phasef', '-d', 'rush_phasef'], true);
      const rd = docker(['exec', REDIS_CONTAINER, 'redis-cli', 'ping'], true);
      if (pg.includes('accepting connections') && rd === 'PONG') break;
      await new Promise((r) => setTimeout(r, 300));
    }

    docker([
      'run', '-d', '--name', BACKEND_CONTAINER,
      '--network', NETWORK,
      '-p', `127.0.0.1:${BACKEND_PORT}:8080`,
      '-e', `DATABASE_URL=jdbc:postgresql://${PG_CONTAINER}:5432/rush_phasef`,
      '-e', 'POSTGRES_USER=rush_phasef',
      '-e', `POSTGRES_PASSWORD=${PG_PASS}`,
      '-e', `REDIS_HOST=${REDIS_CONTAINER}`,
      '-e', 'REDIS_PORT=6379',
      '-e', `RUSH_ADMISSION_SECRET=${ADMISSION_SECRET}`,
      '-e', 'RUSH_ENFORCE_AUTH=false',
      '-e', 'RUSH_ADMISSION_ENFORCE=false',
      '-e', 'RUSH_ENFORCE_WEBHOOK_SIGNATURE=false',
      '-e', 'RUSH_RATE_LIMIT_FAIL_CLOSED=false',
      '-e', 'RUSH_CHAOS_ENABLED=false',
      '-e', 'RUSH_SEED_DEMO_USERS=true',
      '-e', 'RUSH_QUEUE_AUTO_PROMOTE=false',
      '-e', 'RUSH_OUTBOX_ENABLED=true',
      '-e', 'RUSH_OUTBOX_INTERVAL_MS=500',
      '-e', 'RUSH_REAPER_ENABLED=true',
      '-e', 'RUSH_HOLD_TTL_SECONDS=120',
      BACKEND_IMAGE,
    ]);

    await waitReady();
    console.log(`Isolated benchmark backend ready at ${BASE_URL}`);

    const runnerScript = path.resolve('loadtest/run-sustained-benchmark.mjs');
    const child = spawnSync(process.execPath, [runnerScript, '--confirm-isolated'], {
      stdio: 'inherit',
      env: {
        ...process.env,
        RUSH_BENCH_BASE_URL: BASE_URL,
        RUSH_BENCH_ISOLATED: 'true',
        RUSH_BENCH_CONTAINERS: `${BACKEND_CONTAINER},${PG_CONTAINER},${REDIS_CONTAINER}`,
        RUSH_BENCH_PG_CONTAINER: PG_CONTAINER,
        RUSH_BENCH_PG_DB: 'rush_phasef',
        RUSH_BENCH_PG_USER: 'rush_phasef',
        RUSH_BENCH_REDIS_CONTAINER: REDIS_CONTAINER,
        RUSH_BENCH_WARMUP_SECONDS: process.env.RUSH_BENCH_WARMUP_SECONDS || '10',
        RUSH_BENCH_MIXED_DURATION_SECONDS: process.env.RUSH_BENCH_MIXED_DURATION_SECONDS || '45',
        RUSH_BENCH_HOT_DURATION_SECONDS: process.env.RUSH_BENCH_HOT_DURATION_SECONDS || '30',
        RUSH_BENCH_CONCURRENCY_STEPS: process.env.RUSH_BENCH_CONCURRENCY_STEPS || '8,24',
        RUSH_BENCH_MIXED_TARGET_RPS_PER_WORKER: process.env.RUSH_BENCH_MIXED_TARGET_RPS_PER_WORKER || '3',
        RUSH_BENCH_HOT_TARGET_RPS_PER_WORKER: process.env.RUSH_BENCH_HOT_TARGET_RPS_PER_WORKER || '8',
      },
    });
    if (child.status !== 0) {
      process.exitCode = child.status ?? 1;
    }
  } finally {
    console.log('Cleaning up ONLY exact rush-phasef-bench-* resources...');
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
