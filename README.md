# Rush

Live event ticketing and reservation platform built with Java 21, Spring Boot 4.2, PostgreSQL 17, Redis 7, and React 19 / TypeScript. Rush models limited-release drops where many buyers race for the same seats simultaneously, enforcing zero-oversell bookings through PostgreSQL fencing tokens, an atomic Redis waiting room, idempotent simulated checkout, and a transactional outbox worker that issues QR passes.

**Live demo:** [https://rush.bydhanush.dev](https://rush.bydhanush.dev)

> **Interactive demo disclosure:** Payments are **simulated only** — there is no payment processor, no card handling, and no real charges. On the public site, authentication, waiting-room admission, CSRF double-submit protection, HMAC webhook verification, and fail-closed Redis rate limiting are strictly enforced; seeded demo accounts, admin panels, and fault-injection endpoints are disabled. Events shown in the catalog are demo fixtures, not real tickets.

## Screenshots

Guest/public views captured from the Box Office interface (no account identifiers or live ticket QRs shown):

| Event catalog & hero (desktop) | Event detail & strict auth prompt (desktop) | Interactive seat map (mobile) |
|---|---|---|
| ![Rush event catalog and marquee hero](docs/images/events-catalog.jpg) | ![Rush event detail page requiring sign-in to pick a seat](docs/images/event-detail-guest.jpg) | ![Rush mobile interactive seat map showing open, held, and sold seats](docs/images/mobile-seat-map.jpg) |

## What It Does

- **Event discovery & live seat availability:** Responsive catalog with category filters, search, venue detail stubs, and real-time Server-Sent Events (SSE) updates pushed over Nginx/Caddy without buffering.
- **Virtual waiting room & admission control:** Atomic Redis Lua FIFO queue (`JOIN_SCRIPT` / `PROMOTE_COMMIT_SCRIPT`) issuing HMAC-SHA256 admission tokens bound to `(eventId, userId, exp)` so seat-hold endpoints never get bypassed.
- **Zero-oversell seat holds:** Three pluggable hold strategies (`POSTGRES_CONDITIONAL`, `POSTGRES_PESSIMISTIC`, `REDIS_GATE_POSTGRES`), all backed by PostgreSQL as the single source of truth with opaque `hold_token` fencing, per-user active hold caps, and automatic expiry reaping.
- **Idempotent simulated checkout & QR pass issuance:** Browser checkout (`POST /api/demo/checkout`) and server-to-server webhook confirmation (`POST /api/payments/webhook`, HMAC-SHA256 verified in `prod`) write seat state, reservation, payment, and outbox rows inside a single PostgreSQL transaction. A `FOR UPDATE SKIP LOCKED` worker drains outbox rows idempotently (`ON CONFLICT (reservation_id) DO NOTHING`) to issue printable QR passes.
- **Late-payment refund saga:** If a payment arrives after a hold expired and another buyer reacquired the seat, the fencing check rejects the stale confirmation and atomically records `REFUND_REQUIRED` with a compensating `PAYMENT_REFUND_REQUESTED` outbox event.
- **Local engineering console:** Available only in local dev mode (`SPRING_PROFILES_ACTIVE` unset / non-`prod`) with live PostgreSQL stats, outbox/ledger/audit inspectors, organizer event creation, and a concurrency lab comparing all three hold strategies.

## Architecture & Request Flow

```mermaid
flowchart LR
    Client["Browser / API Client"] -->|HTTPS / TLS 1.3| Gateway["Public HTTPS Gateway (Caddy)"]
    Gateway -->|"Private network (flush_interval -1, overwrites XFF)"| Nginx["Private Nginx 1.27 (frontend container)"]
    Nginx -->|"Static /assets + CSP"| SPA["React 19 SPA"]
    Nginx -->|"/api/* & SSE /stream"| Backend["Spring Boot 4.2 (Java 21 · Virtual Threads)"]
    Nginx -->|"/actuator/health*"| Backend
    Nginx -->|"/actuator/prometheus"| Blocked["403 Forbidden"]
    Backend --> PG["PostgreSQL 17 (Source of Truth · hold_token fencing · Outbox)"]
    Backend --> Redis["Redis 7 (AOF · Waiting Room · Rate Limits · Revocation · Seat Gate)"]
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the seat state machine, database invariants, waiting-room Lua scripts, CSRF/cookie security model, and failure-recovery semantics.

## Stack

- **Backend:** Java 21, Spring Boot 4.2.1, Spring MVC (virtual threads), JDBC/JPA, Flyway (`V1`–`V5`), Micrometer Prometheus
- **Data:** PostgreSQL 17 (authoritative source of truth), Redis 7 (`appendonly yes`, `noeviction`)
- **Frontend:** React 19, TypeScript, Vite 6, Recharts, `qrcode.react`, Playwright E2E
- **Infrastructure:** Docker Compose (BuildKit cache mounts), Nginx 1.27, Caddy 2
- **Load & Failure Tooling:** `loadtest/run-benchmark.mjs`, `loadtest/run-isolated-sustained.mjs`, `loadtest/verify-failure-recovery.mjs`, `loadtest/rush-benchmark.js` (k6)

## Engineering Case Study: Measured Evidence

All benchmark and recovery numbers below were measured on an **isolated single-host local Docker stack on a laptop** (`win32`, 12 logical CPUs, `15.71 GiB` RAM, Node.js `v26.10.0`, Java 21 virtual threads, PostgreSQL 17, Redis 7, HikariCP pool `30`). **These are not production capacity benchmarks.** Raw audited artifacts live in [docs/evidence/](docs/evidence/README.md).

### Burst Contention vs. Sustained Completed Bookings

Keep hold-attempt rejection rates strictly separate from completed booking throughput:

| Workload | Metric | Measured Result | Exact Meaning |
|---|---|---|---|
| **Hot-seat synchronized burst** (`250` VUs, 1 seat, `REDIS_GATE_POSTGRES`) | Hold attempts/sec | **1,830.22 req/s** (`116.25 ms` P95) | **`1` winning hold + `249` expected `409` conflicts** — **NOT** successful bookings/sec |
| **Stampede burst** (`250` VUs, 100 seats, `REDIS_GATE_POSTGRES`) | Hold attempts/sec | **1,309.84 req/s** (`174.64 ms` P95) | `100` winning holds + `150` expected `409` conflicts, `0` oversells |
| **Sustained mixed workload** (`24` VUs, 36.5–37.0s, 2×480-seat events) | Completed simulated bookings/sec | **6.78–6.80 bookings/s** (`248–251` completed) | Rate-paced end-to-end simulated bookings (`65%` hold+release / `25%` hot window / `10%` checkout), `0` oversells, exact ticket match after outbox drain |
| **Sustained hot-seat offload** (`24` VUs, 30s, `192` offered req/s) | DB pressure reduction | Hikari active **`1`** vs `8–11`; PG commits **`167`** vs `321–323` (`~48%` lower) | `REDIS_GATE_POSTGRES` shed `5,759` expected `409` conflicts at Redis (`10.58 ms` P95 vs `15.33–17.40 ms` DB-only) |

Across all 12 burst runs and all 12 sustained runs: **0 oversold seats, 0 unexpected errors, 0 PostgreSQL deadlocks.** Full tables, latency outliers (`~2.1s` max tail disclosure), methodology, and reproduction commands are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

### Failure Recovery Verification (Isolated Containers)

Executed via [`loadtest/verify-failure-recovery.mjs`](loadtest/verify-failure-recovery.mjs) ([`docs/evidence/failure-recovery-2026-12-26.json`](docs/evidence/failure-recovery-2026-12-26.json)):

- **Strict Redis outage:** `/actuator/health` returned `503 DOWN`; auth/login, session revocation, and queue routes failed closed (`503`). AOF-persisted waiting-room entry survived restart; recovered in **`395.24 ms`** after `docker start`.
- **Degraded Redis outage (`REDIS_GATE_POSTGRES`):** 20 concurrent hot-seat contenders fell back cleanly to PostgreSQL with **`1` win (`201`), `19` conflicts (`409`), `0` errors, `0` oversells**; recovered in **`1,187.98 ms`**.
- **Backend `SIGKILL` at controlled post-commit boundary:** After a committed payment wrote `outbox_events=PENDING` (with outbox polling disabled on container A), `docker kill` terminated container A; replacement container B reached readiness in **`7,230.76 ms`** and drained the outbox (`PUBLISHED`, `tickets=1`, `payments=1`) in **`7,613.50 ms`**.
- **Concurrent signed duplicate webhooks:** `10/10` same-`Idempotency-Key` and `5/5` different-key / same-`providerPaymentId` replays returned `200 replayed=true`; tampered/expired signatures returned `401`; conflicting payload returned `422`.
- **Expired hold & late-payment refund saga:** Redis gate cleaned up after reap (`2,200 ms` lag); late User A payment transitioned `REFUND_REQUIRED` -> `REFUNDED` while User B kept the sole ticket.

## Test Verification Matrix

| Suite | Count / Scope | Status |
|---|---|---|
| Backend unit + Testcontainers integration (`cd backend; ./mvnw -B -ntp test`) | **61** tests | Passed (61/61, 0 failed, 0 errors, 0 skipped) |
| Frontend unit tests (`cd frontend; npm test`) | **15** tests | Passed (15/15, `node --test`) |
| Frontend typecheck & production build (`npm run typecheck`, `npm run build`) | TypeScript + Vite bundle | Passed |
| Compose & CI/CD checks (`docker compose config`, YAML, `bash -n`, mocked `deploy/release.sh`) | 3 Compose files, 2 workflows, 7 harness tests | Passed |
| Browser E2E (`npm run test:e2e:local` + `npm run test:e2e:strict`) | **9** tests (`7` desktop + `1` mobile + `1` strict TLS edge) | Verified locally on constrained `1.00 vCPU / 496 MiB` stack |
| Live public E2E (`https://rush.bydhanush.dev`) | **1** simulated checkout + QR ticket issuance | Verified on live site prior to release prep (not re-run) |
| GitHub Actions CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) | YAML validated locally | **Not yet executed remotely on GitHub** |
| Human usability testing | — | **Not yet conducted** |

## Local Quickstart

Prerequisite: Docker Engine with Docker Compose and BuildKit enabled.

```bash
# Start full local dev stack (PostgreSQL 17, Redis 7, Backend, Nginx/React, Prometheus, Grafana)
docker compose --profile full up -d --build
```

On PowerShell, if host port `5432` is already bound:

```powershell
$env:POSTGRES_PORT = "5433"
docker compose --profile full up -d --build
```

Local loopback-only endpoints (`127.0.0.1`):
- **App (Catalog, Seat Map, Tickets, Console):** `http://localhost:3000`
- **Backend Health:** `http://localhost:8080/actuator/health`
- **Prometheus:** `http://localhost:9090`
- **Grafana:** `http://localhost:3001` (`admin` / `rush_local_grafana_change_me` default; override via `GRAFANA_ADMIN_PASSWORD`)

For source-level development:

```bash
docker compose up -d          # PostgreSQL 17 & Redis 7
cd backend && ./mvnw spring-boot:run   # or .\mvnw.cmd on Windows
cd frontend && npm install && npm run dev
```

### Local Dev vs. Live Public Mode

| Setting | Local Dev ([`docker-compose.yml`](docker-compose.yml)) | Live Public Demo ([`docker-compose.vps-small.yml`](docker-compose.vps-small.yml)) |
|---|---|---|
| Seeded demo accounts (`organizer@rush.local`, `attendee@rush.local`) | Enabled (`rush.seed-demo-users=true`) | **Disabled** (register your own account) |
| Admin / Chaos Lab / fault injection | Enabled (`rush.chaos.enabled=true`) | **Disabled** (locked by `ProductionSecurityGuard`) |
| Auth, admission queue, CSRF, HMAC webhooks, fail-closed RL | Relaxed for local tests/benchmarks | **Strictly enforced** (`SPRING_PROFILES_ACTIVE=prod`) |
| Simulated browser checkout (`POST /api/demo/checkout`) | Enabled (no real charges) | Enabled (authenticated, rate-limited, no real charges) |
| Resource cap | Unconstrained laptop default | **`496 MiB` hard cap** (`320` backend / `96` PG / `48` Redis / `32` frontend) |

Local dev-only seeded accounts (never exist on the public site):
- `ADMIN`: `organizer@rush.local` / `organizer123`
- `USER`: `attendee@rush.local` / `rush1234`

## Live Operational Configuration

The public deployment at [https://rush.bydhanush.dev](https://rush.bydhanush.dev) runs on a constrained compact profile documented in [docs/VPS_SMALL_RUNBOOK.md](docs/VPS_SMALL_RUNBOOK.md):

- **Isolation:** Public HTTPS gateway (Caddy, ports `80`/`443`) forwards over a private network to an isolated 4-container Rush app stack with no direct public database, Redis, or backend ports.
- **Hard memory cap:** `496 MiB` total (`memswap_limit == mem_limit`, zero swap reliance), tuned for low-traffic portfolio demo usage — not production load.
- **Backups:** Daily PostgreSQL `pg_dump` backups stored on the same host with **14-day retention**.
- **CI/CD posture:** Remote CI has not run yet (no Git remote configured). A disabled-by-default GHCR publish and guarded release workflow is prepared in [`.github/workflows/cd.yml`](.github/workflows/cd.yml) with setup instructions in [docs/CI_CD_SETUP.md](docs/CI_CD_SETUP.md).
- **Known limits:** Simulated payments only; single-node PostgreSQL 17 and Redis 7 (no HA failover); same-host backups (no offsite replication yet); no production load benchmarks; no human usability testing yet.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — seat state machine, DB invariants, waiting-room atomicity, failure recovery
- [docs/BENCHMARKS.md](docs/BENCHMARKS.md) — full burst and sustained benchmark methodology, raw tables, tradeoffs, caveats
- [docs/evidence/README.md](docs/evidence/README.md) — audited raw benchmark and failure-recovery JSON/CSV evidence
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — standard VPS production guide, backup/restore, rollback, troubleshooting
- [docs/VPS_SMALL_RUNBOOK.md](docs/VPS_SMALL_RUNBOOK.md) — compact `496 MiB` deployment profile and resource budget
- [docs/CI_CD_SETUP.md](docs/CI_CD_SETUP.md) — future GHCR publish & guarded deploy setup (disabled by default)
- [docs/INTERVIEW_DEMO_SCRIPT.md](docs/INTERVIEW_DEMO_SCRIPT.md) — 5-minute walkthrough script
- [SECURITY.md](SECURITY.md) — security checklist and control inventory
- [CONTRIBUTING.md](CONTRIBUTING.md) — developer workflow and verification commands
- [DESIGN.md](DESIGN.md) — visual design system and accessibility tokens
