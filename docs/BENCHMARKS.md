# Rush Contention Benchmark Report

This document records **actual measured results** from isolated local Docker stacks using:
- **Burst spike suite (Phase D):** [`loadtest/run-benchmark.mjs`](../loadtest/run-benchmark.mjs)
- **Sustained mixed & hot-seat suite (Phase F):** [`loadtest/run-sustained-benchmark.mjs`](../loadtest/run-sustained-benchmark.mjs) via [`loadtest/run-isolated-sustained.mjs`](../loadtest/run-isolated-sustained.mjs)

Burst and sustained results are kept **strictly separate**; no numbers are extrapolated or fabricated, and single-host local numbers are **not** production capacity claims.

## Phase F — Sustained Performance Benchmarks (2026-12-26)

Bounded, rate-paced sustained workloads executed sequentially against freshly created isolated loopback containers (`rush-phasef-bench-backend`, `rush-phasef-bench-pg`, `rush-phasef-bench-redis` on `127.0.0.1:18083`, `15435`, `16381`).

| Field | Value |
|---|---|
| Run Timestamp (UTC) | `2026-12-26T07:05:47.403Z` – `2026-12-26T07:14:11.224Z` |
| Runner | `node-http-sustained` ([`loadtest/run-sustained-benchmark.mjs`](../loadtest/run-sustained-benchmark.mjs)) |
| Host Hardware | `win32` 10.0.26300 (`x64`), 12th Gen Intel Core i5-12450HX (12 logical CPUs), 15.71 GiB RAM |
| Client Runtime | Node.js `v26.10.0` (loopback `127.0.0.1:18083`) |
| Backend Container | `rush-backend:phasef` (OpenJDK 21, Spring Boot 4.2.1, virtual threads `true`, HikariCP max `30`) |
| Database / Cache | PostgreSQL `17` (`postgres:17-alpine`), Redis `7` (`redis:7-alpine`, `appendonly yes`, `noeviction`) |
| Warmup | `10s` per strategy on disposable event (excluded from measured rows) |
| `SUSTAINED_MIXED` Mix | `35s` target window (`36.2–37.0s` actual incl. drain), 2 fresh 480-seat events (`960` seats, `600` bookable), `65%` hold+release / `25%` 10-seat hot window / `10%` completed simulated booking, `50ms` think time |
| `SUSTAINED_HOT_SEAT` Mix | `30s` target window (`30.1s` actual), 1 hot seat (conflict rejection measured **separately** from completed bookings) |
| Raw Artifacts (audited snapshot) | [`docs/evidence/sustained-benchmark-2026-12-26.json`](evidence/sustained-benchmark-2026-12-26.json), [`sustained-benchmark-2026-12-26.csv`](evidence/sustained-benchmark-2026-12-26.csv) |

### Sustained Workload Outcomes (12/12 Runs Passed All Invariants)

Every run achieved `0` oversold seats, `0` HTTP `429` hits, `0` unexpected errors, `0` PostgreSQL deadlocks, `100%` PG buffer cache hit ratio, and exact ticket counts matching completed bookings after outbox drain.

| Scenario | Strategy | VUs | Dur (s) | Offered / Achieved Hold RPS | Total HTTP RPS | Hold `201` / `409` / Err | Completed Bookings (`rate`) | Hold P50 / P95 / P99 / Max (ms) | Confirm P95 (ms) | Oversold |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `SUSTAINED_MIXED` | `POSTGRES_CONDITIONAL` | 8 | 36.39 | 24 / 22.59 | 45.18 | 822 / 0 / 0 | 83 (2.28/s) | 12.33 / 26.59 / 33.04 / 2,146.50 | 16.66 | **0** |
| `SUSTAINED_MIXED` | `POSTGRES_PESSIMISTIC` | 8 | 37.04 | 24 / 22.62 | 45.25 | 838 / 0 / 0 | 83 (2.24/s) | 11.73 / 22.57 / 26.85 / 2,120.32 | 16.48 | **0** |
| `SUSTAINED_MIXED` | `REDIS_GATE_POSTGRES` | 8 | 36.24 | 24 / 22.60 | 45.20 | 819 / 0 / 0 | 81 (2.24/s) | 10.97 / 22.06 / 30.24 / 38.96 | 14.99 | **0** |
| `SUSTAINED_MIXED` | `POSTGRES_CONDITIONAL` | 24 | 36.49 | 72 / 67.96 | 132.21 | 2,345 / 135 / 0 | 248 (6.80/s) | 14.56 / 64.00 / 102.52 / 2,196.00 | 65.91 | **0** |
| `SUSTAINED_MIXED` | `POSTGRES_PESSIMISTIC` | 24 | 36.96 | 72 / 67.90 | 133.00 | 2,406 / 104 / 0 | 251 (6.79/s) | 9.04 / 28.06 / 39.54 / 2,088.34 | 25.94 | **0** |
| `SUSTAINED_MIXED` | `REDIS_GATE_POSTGRES` | 24 | 37.02 | 72 / 67.91 | 132.64 | 2,396 / 118 / 0 | 251 (6.78/s) | 10.34 / 24.33 / 41.31 / 2,111.64 | 17.19 | **0** |
| `SUSTAINED_HOT_SEAT` | `POSTGRES_CONDITIONAL` | 8 | 30.12 | 64 / 63.76 | 63.76 | 1 / 1,919 / 0 | 0 (0/s) | 5.53 / 10.96 / 14.56 / 2,118.27 | — | **0** |
| `SUSTAINED_HOT_SEAT` | `POSTGRES_PESSIMISTIC` | 8 | 30.11 | 64 / 63.77 | 63.77 | 1 / 1,919 / 0 | 0 (0/s) | 5.49 / 11.46 / 17.62 / 2,128.10 | — | **0** |
| `SUSTAINED_HOT_SEAT` | `REDIS_GATE_POSTGRES` | 8 | 30.12 | 64 / 63.75 | 63.75 | 1 / 1,919 / 0 | 0 (0/s) | 4.05 / 7.26 / 9.62 / 2,116.50 | — | **0** |
| `SUSTAINED_HOT_SEAT` | `POSTGRES_CONDITIONAL` | 24 | 30.11 | 192 / 191.30 | 191.30 | 1 / 5,759 / 0 | 0 (0/s) | 8.24 / 15.33 / 22.97 / 2,135.20 | — | **0** |
| `SUSTAINED_HOT_SEAT` | `POSTGRES_PESSIMISTIC` | 24 | 30.12 | 192 / 191.23 | 191.23 | 1 / 5,759 / 0 | 0 (0/s) | 10.20 / 17.40 / 26.14 / 2,142.59 | — | **0** |
| `SUSTAINED_HOT_SEAT` | `REDIS_GATE_POSTGRES` | 24 | 30.12 | 192 / 191.24 | 191.24 | 1 / 5,759 / 0 | 0 (0/s) | 5.20 / 10.58 / 17.94 / 2,118.02 | — | **0** |

### Sustained Resource & DB/Redis Telemetry

Sampled every `2s` via `docker stats --no-stream` + `/api/ops/system` (`10` samples per mixed run) and exact start/end deltas of `pg_stat_database` and Redis `INFO stats`:

| Scenario | Strategy | VUs | Backend CPU mean/max (%) | Backend Mem max (MiB) | PG CPU mean/max (%) | PG Mem max (MiB) | Redis CPU mean/max (%) | Redis Mem max (MiB) | Hikari Active/Pending Max | JVM Heap max (MiB) | PG `xact_commit` Δ | PG Deadlocks | Redis Cmds Δ |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `SUSTAINED_MIXED` | `POSTGRES_CONDITIONAL` | 8 | 1.37 / 2.62 | 348.8 | 0.31 / 0.50 | 92.3 | 0.86 / 1.17 | 6.0 | 8 / 0 | 75 | 2,097 | 0 | 6,597 |
| `SUSTAINED_MIXED` | `POSTGRES_PESSIMISTIC` | 8 | 1.37 / 5.28 | 349.8 | 0.30 / 0.81 | 95.3 | 0.86 / 1.09 | 5.9 | 8 / 0 | 79 | 2,257 | 0 | 6,725 |
| `SUSTAINED_MIXED` | `REDIS_GATE_POSTGRES` | 8 | 2.70 / 10.79 | 350.2 | 0.25 / 0.59 | 97.0 | 0.85 / 1.07 | 5.8 | 8 / 0 | 81 | 2,129 | 0 | 8,211 |
| `SUSTAINED_MIXED` | `POSTGRES_CONDITIONAL` | 24 | 1.87 / 9.90 | 351.5 | 0.39 / 1.14 | 136.8 | 0.52 / 0.74 | 6.1 | 12 / 0 | 85 | 5,768 | 0 | 19,321 |
| `SUSTAINED_MIXED` | `POSTGRES_PESSIMISTIC` | 24 | 0.92 / 2.69 | 371.3 | 0.33 / 0.98 | 142.9 | 0.58 / 0.88 | 5.8 | 11 / 0 | 96 | 5,938 | 0 | 19,685 |
| `SUSTAINED_MIXED` | `REDIS_GATE_POSTGRES` | 24 | 0.93 / 1.79 | 396.1 | 0.46 / 1.36 | 146.6 | 0.77 / 1.06 | 5.9 | 22 / 0 | 101 | 5,902 | 0 | 24,571 |
| `SUSTAINED_HOT_SEAT` | `POSTGRES_CONDITIONAL` | 8 | 0.73 / 1.17 | 396.2 | 0.49 / 0.58 | 148.4 | 0.94 / 1.46 | 6.7 | 8 / 0 | 113 | 387 | 0 | 7,698 |
| `SUSTAINED_HOT_SEAT` | `POSTGRES_PESSIMISTIC` | 8 | 1.30 / 4.01 | 428.8 | 0.34 / 0.42 | 148.1 | 0.89 / 1.05 | 5.8 | 8 / 0 | 128 | 225 | 0 | 7,698 |
| `SUSTAINED_HOT_SEAT` | `REDIS_GATE_POSTGRES` | 8 | 1.19 / 4.78 | 428.8 | 0.31 / 0.46 | 147.9 | 0.84 / 1.03 | 5.8 | **1 / 0** | 128 | **160** | 0 | 9,618 |
| `SUSTAINED_HOT_SEAT` | `POSTGRES_CONDITIONAL` | 24 | 0.94 / 2.58 | 429.3 | 0.33 / 0.40 | 148.1 | 0.93 / 1.25 | 6.7 | 8 / 0 | 120 | 321 | 0 | 23,061 |
| `SUSTAINED_HOT_SEAT` | `POSTGRES_PESSIMISTIC` | 24 | 1.24 / 3.97 | 429.7 | 0.37 / 0.45 | 148.8 | 1.03 / 1.20 | 6.5 | 11 / 0 | 112 | 323 | 0 | 23,061 |
| `SUSTAINED_HOT_SEAT` | `REDIS_GATE_POSTGRES` | 24 | 0.72 / 1.11 | 465.3 | 0.25 / 0.32 | 149.4 | 1.07 / 1.47 | 6.2 | **1 / 0** | 145 | **167** | 0 | 28,821 |

### Sustained Run Takeaways & Honest Limits

1. **DB offload under sustained hot-seat contention:** At `24` VUs / `192` offered RPS (`5,759` expected `409` rejections in `30s`), `REDIS_GATE_POSTGRES` kept **HikariCP active connections at `1`** (vs `8–11` DB-only) and reduced PostgreSQL committed transactions by **~48%** (`167` vs `321–323`), cutting hold P95 from `15.33–17.40 ms` to **`10.58 ms`** at the cost of ~`25%` more Redis commands (`28,821` vs `23,061`).
2. **Mixed workload parity:** Because `SUSTAINED_MIXED` is intentionally rate-paced below saturation (`~23–68` hold RPS, `~2.2–6.8` completed bookings/s), all three strategies matched the offered rate with `0` errors. At `24` VUs, `REDIS_GATE_POSTGRES` achieved the lowest hold P95 (`24.33 ms`) and confirm P95 (`17.19 ms`), with `POSTGRES_PESSIMISTIC` close behind (`28.06 ms` / `25.94 ms`) and `POSTGRES_CONDITIONAL` higher (`64.00 ms` / `65.91 ms`) in this single trial.
3. **Tail outlier (`~2.1s` max) disclosure:** Eleven of twelve runs recorded one or two `~2.09–2.20s` `max` latency outliers while P99 stayed `9.6–41.3 ms` (`102.5 ms` for 24-VU conditional mixed). Likely cause is single-host Windows/WSL2 scheduling jitter from spawning `docker stats` CLI subprocesses every `2s` plus background reaper/outbox timers on the shared laptop; not a lock deadlock (`pg_deadlocks=0` across all runs).
4. **Limits:** Single-host loopback, non-strict auth/webhook mode (no HMAC or admission-token overhead), single trial per cell, and `docker stats --no-stream` point sampling (not continuous kernel profiling). Rate-paced throughput measures steady-state latency and resource efficiency, not maximum saturation ceiling.

### Reproduce Sustained Benchmarks (Isolated Stack)

```powershell
$env:RUSH_BENCH_WARMUP_SECONDS = "10"
$env:RUSH_BENCH_MIXED_DURATION_SECONDS = "35"
$env:RUSH_BENCH_HOT_DURATION_SECONDS = "30"
$env:RUSH_BENCH_CONCURRENCY_STEPS = "8,24"
node loadtest/run-isolated-sustained.mjs
```

---

## Phase D — Synchronized Burst Benchmarks (2026-12-25)

## Environment & Test Configuration

| Field | Value |
|---|---|
| Run Timestamp (UTC) | `2026-12-25T16:09:41.659Z` – `2026-12-25T16:09:51.693Z` |
| Runner | `node-http` ([`loadtest/run-benchmark.mjs`](../loadtest/run-benchmark.mjs)) |
| Host Hardware | `win32` 10.0.26300 (`x64`), 12th Gen Intel Core i5-12450HX (12 logical CPUs), 15.71 GiB RAM |
| Client Runtime | Node.js `v26.10.0` (single host over loopback `127.0.0.1:18080`) |
| Backend Container | `rush-backend:phase-d` (Eclipse Temurin OpenJDK 21, Spring Boot 4.2.1, virtual threads `true`, HikariCP max pool `30`) |
| Database | PostgreSQL `17.11` (`postgres:17-alpine`) |
| Cache / Gate | Redis `7.4.12` (`redis:7-alpine`, `appendonly yes`, `noeviction`) |
| Fixture Event | `11111111-1111-1111-1111-111111111111` (100 seats, `holdTtlSeconds=120`) |
| Warmup | 20 VUs per strategy (excluded from measured rows) |
| Payment / Replay Check | Enabled on the `100`-VU tier (`3` concurrent duplicate webhooks per accepted hold) |
| Raw Artifact (audited snapshot) | [`docs/evidence/burst-benchmark-2026-12-25.json`](evidence/burst-benchmark-2026-12-25.json) (zero secrets/tokens) |

## Measured Results (2026-12-25, Local Isolated Stack)

All 12 measured runs passed every invariant check (`0` oversold seats, `0` unexpected errors, `0` HTTP 429 rate-limit hits, exact winning holds, exact confirmed reservations, exact tickets issued, and exact idempotency replay counts).

| Scenario | Strategy | VUs | Accepted (`201`) | Conflict (`409`) | `429` | Unexpected Err | Throughput (req/s) | P50 (ms) | P95 (ms) | P99 (ms) | Confirmed | Tickets | Replays | Oversold |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `STAMPEDE` | `POSTGRES_CONDITIONAL` | 100 | 100 | 0 | 0 | 0 | 346.19 | 214.86 | 261.41 | 263.87 | 100 | 100 | 200 | **0** |
| `STAMPEDE` | `POSTGRES_PESSIMISTIC` | 100 | 100 | 0 | 0 | 0 | 498.88 | 150.77 | 175.02 | 177.50 | 100 | 100 | 200 | **0** |
| `STAMPEDE` | `REDIS_GATE_POSTGRES` | 100 | 100 | 0 | 0 | 0 | 606.41 | 138.59 | 155.80 | 157.93 | 100 | 100 | 200 | **0** |
| `STAMPEDE` | `POSTGRES_CONDITIONAL` | 250 | 100 | 150 | 0 | 0 | 825.71 | 217.78 | 274.33 | 280.40 | 0 | 0 | — | **0** |
| `STAMPEDE` | `POSTGRES_PESSIMISTIC` | 250 | 100 | 150 | 0 | 0 | 1,112.31 | 159.84 | 204.54 | 214.37 | 0 | 0 | — | **0** |
| `STAMPEDE` | `REDIS_GATE_POSTGRES` | 250 | 100 | 150 | 0 | 0 | 1,309.84 | 132.74 | 174.64 | 180.87 | 0 | 0 | — | **0** |
| `HOT_SEAT` | `POSTGRES_CONDITIONAL` | 100 | 1 | 99 | 0 | 0 | 1,078.44 | 70.34 | 83.96 | 85.15 | 1 | 1 | 2 | **0** |
| `HOT_SEAT` | `POSTGRES_PESSIMISTIC` | 100 | 1 | 99 | 0 | 0 | 981.10 | 66.18 | 91.81 | 93.54 | 1 | 1 | 2 | **0** |
| `HOT_SEAT` | `REDIS_GATE_POSTGRES` | 100 | 1 | 99 | 0 | 0 | 1,213.26 | 63.87 | 68.61 | 69.72 | 1 | 1 | 2 | **0** |
| `HOT_SEAT` | `POSTGRES_CONDITIONAL` | 250 | 1 | 249 | 0 | 0 | 645.61 | 205.78 | 354.81 | 363.74 | 0 | 0 | — | **0** |
| `HOT_SEAT` | `POSTGRES_PESSIMISTIC` | 250 | 1 | 249 | 0 | 0 | 839.41 | 256.02 | 259.30 | 262.45 | 0 | 0 | — | **0** |
| `HOT_SEAT` | `REDIS_GATE_POSTGRES` | 250 | 1 | 249 | 0 | 0 | 1,830.22 | 111.77 | 116.25 | 118.02 | 0 | 0 | — | **0** |

### Payment Confirmation & Webhook Replay Summary (`100`-VU Tier)

| Scenario | Strategy | Webhook Requests | Confirmed (`replayed=false`) | Replayed (`replayed=true`) | Unexpected Err | Duration (ms) | P95 (ms) |
|---|---|---:|---:|---:|---:|---:|---:|
| `STAMPEDE` | `POSTGRES_CONDITIONAL` | 300 | 100 | 200 | 0 | 669.21 | 610.84 |
| `STAMPEDE` | `POSTGRES_PESSIMISTIC` | 300 | 100 | 200 | 0 | 482.85 | 456.52 |
| `STAMPEDE` | `REDIS_GATE_POSTGRES` | 300 | 100 | 200 | 0 | 347.91 | 318.97 |
| `HOT_SEAT` | `POSTGRES_CONDITIONAL` | 3 | 1 | 2 | 0 | 14.23 | 13.88 |
| `HOT_SEAT` | `POSTGRES_PESSIMISTIC` | 3 | 1 | 2 | 0 | 11.57 | 11.46 |
| `HOT_SEAT` | `REDIS_GATE_POSTGRES` | 3 | 1 | 2 | 0 | 11.90 | 11.60 |

## Tradeoffs & Observations

1. **Redis fast-fail pre-gating (`REDIS_GATE_POSTGRES`) consistently led under burst contention:** At `250` VUs it delivered **1,830.22 req/s** (`116.25 ms` P95) on `HOT_SEAT` (**2.83×** `POSTGRES_CONDITIONAL`, **2.18×** `POSTGRES_PESSIMISTIC`) and **1,309.84 req/s** (`174.64 ms` P95) on `STAMPEDE` (**1.59×** `POSTGRES_CONDITIONAL`, **1.18×** `POSTGRES_PESSIMISTIC`) by rejecting losing contention at Redis before requests wait on the 30-connection HikariCP pool.
2. **PostgreSQL row locking vs conditional update:** In this single-host run, `POSTGRES_PESSIMISTIC` outperformed `POSTGRES_CONDITIONAL` on the `100`/`250`-VU `STAMPEDE` and `250`-VU `HOT_SEAT` runs, while `POSTGRES_CONDITIONAL` had slightly higher throughput and lower P95 on the `100`-VU `HOT_SEAT` run (`1,078.44` vs `981.10` req/s). Both guaranteed zero oversells. Strategy choice depends on pool sizing, query structure, and whether Redis is available.
3. **Correctness boundary:** Redis is strictly a contention-shedding optimization; PostgreSQL conditional updates, fencing tokens (`hold_token`), partial unique index `uq_confirmed_reservation_per_seat`, `idempotency_keys`, and `FOR UPDATE SKIP LOCKED` outbox workers remain the sole authority for seat ownership and ticket issuance.

## Limitations & Methodology Caveats

- **Single-host loopback:** Load generator, JVM, PostgreSQL, and Redis shared one Windows laptop (Docker Desktop WSL2 VM). CPU scheduling, loopback networking, and disk I/O compete with the system under test.
- **Short burst, single trial per cell:** Each row is one synchronized burst after a 20-VU warmup, not a steady-state multi-minute soak or multi-trial confidence interval. Variance between runs on a laptop can easily shift small differences (such as 100-VU `HOT_SEAT` conditional vs pessimistic).
- **Local non-strict mode:** Auth enforcement, waiting-room admission tokens, and HMAC webhook signature checks are disabled in the local dev fixture so the benchmark isolates hold/confirm contention. Production profile adds token verification, HMAC verification, CSRF/cookie checks, and stricter rate limiting (`30 req / 10s`).
- **`k6` note:** `k6` was not installed on this machine, so the measured Phase D runs used the zero-dependency Node.js runner [`loadtest/run-benchmark.mjs`](../loadtest/run-benchmark.mjs). [`loadtest/rush-benchmark.js`](../loadtest/rush-benchmark.js) is maintained for running the same scenarios with `grafana/k6`.

## How to Reproduce Locally

Start an isolated local dev stack (non-prod profile, `RUSH_CHAOS_ENABLED=true`, seeded demo accounts enabled):

```powershell
# Example targeting a local dev stack on port 8080 (or 18080 for an isolated override)
$env:RUSH_BENCH_BASE_URL = "http://127.0.0.1:8080"
$env:RUSH_BENCH_CONCURRENCY = "100,250"
$env:RUSH_BENCH_SCENARIOS = "STAMPEDE,HOT_SEAT"
$env:RUSH_BENCH_STRATEGIES = "POSTGRES_CONDITIONAL,POSTGRES_PESSIMISTIC,REDIS_GATE_POSTGRES"
$env:RUSH_BENCH_CONFIRM = "true"
$env:RUSH_BENCH_DUP_WEBHOOKS = "3"
node loadtest/run-benchmark.mjs
```

Equivalent `k6` command (when `k6` or Docker image `grafana/k6` is available):

```powershell
docker run --rm -i -v "${PWD}\loadtest:/scripts" grafana/k6 run `
  -e BASE_URL=http://host.docker.internal:8080 `
  -e STRATEGY=REDIS_GATE_POSTGRES -e SCENARIO=STAMPEDE -e VUS=100 `
  -e CONFIRM_PAYMENTS=true -e DUPLICATE_WEBHOOKS=3 `
  /scripts/rush-benchmark.js
```
