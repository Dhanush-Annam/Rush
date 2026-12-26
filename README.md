<div align="center">

<h1>Rush</h1>

<p><strong>Discover events, reserve seats, and get your digital ticket.</strong><br/>
Built to handle many customers booking at once without selling the same seat twice.</p>

<p>
  <a href="https://rush.bydhanush.dev"><strong>Try Live Demo &rarr; https://rush.bydhanush.dev</strong></a>
</p>

<p>
  <a href="https://github.com/Dhanush-Annam/Rush/actions/workflows/ci.yml"><img src="https://github.com/Dhanush-Annam/Rush/actions/workflows/ci.yml/badge.svg?branch=main" alt="Rush CI" /></a>
  <img src="https://img.shields.io/badge/Java-21-007396?style=flat-square&logo=openjdk&logoColor=white" alt="Java 21" />
  <img src="https://img.shields.io/badge/Spring_Boot-4.2.1-6DB33F?style=flat-square&logo=springboot&logoColor=white" alt="Spring Boot 4.2.1" />
  <img src="https://img.shields.io/badge/PostgreSQL-17-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL 17" />
  <img src="https://img.shields.io/badge/Redis-7-DC382D?style=flat-square&logo=redis&logoColor=white" alt="Redis 7" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=111827" alt="React 19" />
</p>

<p>
  <a href="#overview">Overview</a> &middot;
  <a href="#workflow">Workflow</a> &middot;
  <a href="#features">Features</a> &middot;
  <a href="#engineering-console-local-only">Console</a> &middot;
  <a href="#architecture">Architecture</a> &middot;
  <a href="#verified-benchmarks">Benchmarks</a> &middot;
  <a href="#api-summary">API</a> &middot;
  <a href="#local-quickstart">Quickstart</a> &middot;
  <a href="#documentation">Docs</a>
</p>

</div>

> **Demo disclosure:** Payments are **simulated only** — no real cards are charged, and all events are sample listings. The public demo requires sign-in, queued access, request protection, signed payment callbacks, and strict rate limits. Built-in demo accounts, organizer admin tools, and stress-test controls are turned off publicly.

<p align="center">
  <img src="docs/images/events-catalog.jpg" alt="Rush desktop event catalog and marquee hero (guest view)" width="100%" />
</p>

## Overview

When a popular event opens, hundreds of people can try to grab the same seat at the same moment. Without careful coordination, basic booking apps can accidentally sell a seat twice, slow down under sudden traffic spikes, or send duplicate tickets when a payment message is retried.

**Rush** handles that busy rush by keeping a single trusted record of every seat in **PostgreSQL 17** while using **Redis 7** to manage waiting-room traffic and fast checks. Each temporary hold uses its own unique token so a late or outdated payment cannot claim a seat after someone else has reserved it. Ticket creation runs through a retryable background queue so duplicate payment updates do not create duplicate passes in tested crash and replay cases.

## Workflow

1. **Browse** — Explore events by category, search by name, and see live seat counts update automatically.
2. **Wait your turn** — During busy drops, join the virtual waiting room in first-come order to receive a short-lived pass to enter booking.
3. **Hold a seat** — Choose an open seat on desktop or mobile to reserve it temporarily while you check out. Expired holds are released automatically.
4. **Confirm & get your ticket** — Finish the simulated checkout (or send a signed payment update). Your seat is confirmed and a digital QR ticket is issued reliably, even if a request is retried.

| Event detail & strict auth gate (desktop) | Interactive seat map (mobile) |
|---|---|
| <img src="docs/images/event-detail-guest.jpg" alt="Rush event detail view prompting guest sign-in" width="100%" /> | <img src="docs/images/mobile-seat-map.jpg" alt="Rush mobile seat map showing open, held, and sold seats" width="260" /> |

## Features

- **Preventing double bookings:** Checks seat availability in a single step so only one buyer wins a contested seat in tested bursts, limits how many active holds one account can keep, and automatically frees expired holds. (See [Architecture](#architecture) for database rules and hold strategies.)
- **Queued access & live seat maps:** Lets shoppers enter busy events through an ordered virtual waiting room, verifies each shopper's short-lived entry pass before booking, and streams seat updates live so pages stay current without constant refreshing.
- **Simulated checkout & reliable retries:** Supports safe demo checkout and signed payment callbacks, retries ticket creation safely after interruptions, avoids duplicate passes on repeated requests, and flags late payments on expired holds for refund.
- **Account safety & local tools:** Uses hashed passwords, protected cookie sessions with sign-out revocation, request-origin checks, activity logs, and local-only organizer and load-simulation dashboards.

## Engineering Console (Local Only)

The engineering console includes the **Chaos & concurrency lab**, **Ops & ledger inspector**, and **Organizer studio**. Admin tools, ledger inspection, and fault/load injection are disabled in the public demo (`RUSH_CHAOS_ENABLED=false`, `RUSH_SEED_DEMO_USERS=false`).

### Chaos Lab (local)

Runs bounded Java 21 virtual-thread bursts against PostgreSQL, Redis, and the transactional outbox, comparing locking strategies and persisting run history. Shown below are three bounded 20-virtual-user stampede runs against the generic **Rush Arena Showcase** fixture (`0` oversold across all three runs; local test output, not production capacity).

<p align="center">
  <img src="docs/images/chaos-lab.jpg" alt="Rush Chaos Lab running 20-virtual-user stampede tests across three locking strategies locally" width="100%" />
</p>

### Admin console (local)

Displays live PostgreSQL, Redis, HikariCP pool, JVM heap, and outbox health alongside inspectable tables for outbox rows, reservations, payments, idempotency keys, and audit logs, with controls to drain pending outbox rows or replay failures.

<p align="center">
  <img src="docs/images/admin-console.jpg" alt="Rush Admin ops and ledger console showing health metrics and published outbox events locally" width="100%" />
</p>

## Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, TypeScript 5.9, Vite 6, Recharts, `lucide-react`, `qrcode.react`, Playwright |
| **Backend** | Java 21 (virtual threads), Spring Boot 4.2.1, Spring MVC, Spring Data JPA / JDBC, Flyway (`V1`–`V6`), Actuator, Micrometer |
| **Data & Queue** | PostgreSQL 17 (source of truth), Redis 7 (`appendonly yes`, `noeviction`, Lua scripts) |
| **Edge & Deploy** | Docker Compose, Nginx 1.27, Caddy 2 |
| **Local Monitoring** | Prometheus 3.2 (collects metrics from `/actuator/prometheus`), Grafana 11.6 (visualizes them) — local `docker-compose.yml` only |
| **Load & QA** | Node.js runners (`loadtest/*.mjs`), k6 script (`loadtest/rush-benchmark.js`), Testcontainers |

Prometheus and Grafana run only in the optional local stack (`docker-compose.yml --profile full`); they are not enabled in `docker-compose.prod.yml`.

## Architecture

Public requests terminate TLS at Caddy 2 and proxy through Nginx 1.27 to Spring Boot 4.2. Metrics endpoints (`/actuator/prometheus`) return `403` through Nginx. Prometheus and Grafana attach only in the local Compose stack.

```mermaid
flowchart LR
    U["Browser / API Client"] -->|HTTPS / TLS| C["Caddy 2 Edge"]
    C -->|"flush_interval -1"| N["Nginx 1.27 (SPA + Proxy)"]
    N -->|"/assets"| SPA["React 19 SPA"]
    N -->|"/api/* & SSE"| API["Spring Boot 4.2 (Java 21)"]
    N -->|"/actuator/prometheus"| X["403 Forbidden"]
    API --> PG["PostgreSQL 17 (Source of Truth)"]
    API --> R["Redis 7 (Queue · Limits · Revocation · Gate)"]
    subgraph Local ["Local Compose Only"]
      PR["Prometheus 3.2"] -->|"scrape /actuator/prometheus"| API
      GF["Grafana 11.6"] --> PR
    end
```

```mermaid
sequenceDiagram
    participant U as Buyer
    participant Q as Redis Queue
    participant A as Spring Boot API
    participant P as PostgreSQL 17
    participant W as Outbox Worker
    U->>Q: POST /queue/join (Lua FIFO)
    Q-->>U: HMAC admission token
    U->>A: POST /reservations/holds
    A->>P: Conditional UPDATE + hold_token
    P-->>U: 201 HELD (or 409 conflict)
    U->>A: Checkout / Signed Webhook
    A->>P: Tx: BOOKED + PAYMENT + OUTBOX(PENDING)
    Note over A,P: Expired/stale hold_token -> REFUND_REQUIRED
    W->>P: FOR UPDATE SKIP LOCKED -> QR Ticket
```

## Project Structure

```text
Rush/
├── backend/              # Spring Boot 4.2 API, Flyway V1-V6, Testcontainers suite
│   └── src/main/java/com/rush/
│       ├── auth/         # Cookie/Bearer auth, CSRF, revocation, PBKDF2
│       ├── queue/        # Redis Lua waiting room, admission tokens, rate limits
│       ├── reservation/  # Hold strategies, Redis gate, idempotency, reaper
│       ├── payment/      # Simulated checkout & HMAC webhook confirmation
│       ├── outbox/       # SKIP LOCKED worker for QR issuance & refunds
│       ├── stream/       # Bounded SSE hub + Redis Pub/Sub bridge
│       └── ops/          # Local stats, ledger, and audit inspectors
├── frontend/             # React 19 SPA, Nginx config, unit & Playwright E2E tests
├── loadtest/             # Burst, sustained, failure-recovery, and k6 scripts
├── monitoring/           # Prometheus scrape config & Grafana provisioning
├── deploy/               # Caddy edge config for generic prod Compose
└── docs/                 # Architecture, benchmarks, deployment, evidence, images
```

## Verified Benchmarks

Measured on an **isolated single-host laptop Docker stack** (`win32`, 12 logical CPUs, `15.71 GiB` RAM, loopback, HikariCP pool `30`). **These are laptop results, not production capacity.** Raw artifacts live in [docs/evidence/](docs/evidence/README.md).

| Workload | Metric | Result | Exact Meaning |
|---|---|---|---|
| **Hot-seat burst** (`250` VUs, 1 seat, `REDIS_GATE_POSTGRES`) | Hold attempts/sec | **1,830.22 req/s** (`116.25 ms` P95) | `1` win + `249` expected `409` conflicts — **not** bookings/sec |
| **Stampede burst** (`250` VUs, 100 seats, `REDIS_GATE_POSTGRES`) | Hold attempts/sec | **1,309.84 req/s** (`174.64 ms` P95) | `100` wins + `150` expected `409` conflicts, `0` oversells |
| **Sustained mixed** (`24` VUs, ~37s, 2&times;480-seat events) | Completed bookings/sec | **6.78–6.80/s** (`248–251` total) | Rate-paced simulated bookings (`65%` hold+release, `25%` hot, `10%` checkout) |
| **Sustained hot-seat** (`24` VUs, 30s, `192` offered req/s) | DB offload | Hikari **`1`** vs `8–11`; PG commits **`167`** vs `321–323` | `5,759` expected `409`s shed at Redis (`10.58 ms` P95 vs `15.33–17.40 ms`) |

All 12 burst and 12 sustained runs recorded **0 oversells, 0 unexpected errors, and 0 PostgreSQL deadlocks**. Occasional `~2.1s` max tail outliers occurred on the shared laptop host while P99 stayed `9.6–41.3 ms` (`102.5 ms` on 24-VU conditional mixed).

**Failure recovery boundaries** ([`failure-recovery-2026-12-26.json`](docs/evidence/failure-recovery-2026-12-26.json)):
- **Redis outage:** Strict profile fails closed (`503`); AOF queue entry survived restart (`395 ms` recovery). Degraded seat gate fell back to PostgreSQL (`1` win / `19` conflicts, `0` oversells, `1.19 s` recovery).
- **Backend `SIGKILL` post-commit:** Controlled boundary with outbox polling paused — replacement container reached readiness in `7.23 s` and drained the pending ticket outbox in `7.61 s` (does not claim kernel-panic or disk-corruption resilience).
- **Duplicate & late webhooks:** `10/10` same-key and `5/5` same-`providerPaymentId` replays returned `200 replayed=true`; tampered/expired signatures returned `401`; conflicting payload returned `422`; late expired-hold payment transitioned `REFUND_REQUIRED` &rarr; `REFUNDED`.

### Verification Status

| Check | Scope | Status |
|---|---|---|
| **Backend unit + Testcontainers** | **64** tests (24 unit, 40 integration) | Passed locally (`64/64`); integration suite passed in three test orders |
| **Frontend unit + build + audit** | **16** tests (`node --test`), `tsc`, `vite build`, `npm audit` | Passed from clean clone (`16/16`, `0` prod vulns) |
| **Browser E2E (local)** | **8** Playwright tests (7 desktop, 1 mobile) on generic stack | Passed from clean clone (`8/8`) |
| **Compose & fail-closed config** | Local Compose + prod missing-secret reject + Caddy `[80, 443]` | Passed from clean clone |
| **Flyway upgrade (`V1`–`V6`)** | Isolated PG 17 repair (`V2`/`V3`/`V4`) + `V6` migration | Passed (`0` data loss, idempotent) |
| **Strict TLS edge E2E** | **1** Playwright strict-edge test | Passed previously (`1/1`) |
| **Live public E2E** | **1** simulated checkout + QR ticket on live demo | Passed previously |

## API Summary

| Domain | Endpoints | Notes |
|---|---|---|
| **Auth** | `POST /api/auth/register`, `login`, `logout`, `GET /me` | Cookie (`HttpOnly`) or Bearer token + CSRF |
| **Catalog & Live** | `GET /api/events`, `/{id}`, `/{id}/seats`, `/{id}/stream` | Paginated catalog + unbuffered SSE |
| **Waiting Room** | `POST /api/events/{id}/queue/join`, `GET /status`, `/stats`, `POST /promote` (admin) | Atomic Lua FIFO + HMAC admission token |
| **Holds & Tickets** | `POST /api/reservations/holds`, `/{id}/release`, `GET /api/tickets` | Fenced `hold_token` + per-user caps |
| **Payments** | `POST /api/demo/checkout`, `POST /api/payments/webhook` | Simulated checkout / HMAC-signed webhook |
| **Ops (Admin/Local)** | `/api/ops/**`, `/api/simulations/**`, `GET /actuator/health` | Metrics endpoint blocked at edge (`403`) |

## Local Quickstart

Requires Docker Engine with Docker Compose and BuildKit enabled.

```bash
docker compose --profile full up -d --build
```

If host port `5432` is already bound (PowerShell):

```powershell
$env:POSTGRES_PORT = "5433"; docker compose --profile full up -d --build
```

Loopback endpoints (`127.0.0.1`): App `http://localhost:3000` &middot; Backend health `http://localhost:8080/actuator/health` &middot; Prometheus `http://localhost:9090` &middot; Grafana `http://localhost:3001` (override `GRAFANA_ADMIN_PASSWORD`).

For source development, start dependencies with `docker compose up -d`, then run `cd backend && ./mvnw spring-boot:run` and `cd frontend && npm install && npm run dev` (Vite port `5173`).

| Mode | Compose File | Seeded Accounts, Ops & Monitoring | Security Enforcement |
|---|---|---|---|
| **Local dev** | `docker-compose.yml` (`--profile full`) | Demo accounts, Chaos Lab, Prometheus & Grafana enabled | Relaxed defaults for local tests/benchmarks |
| **Public full** | `docker-compose.prod.yml` | **Disabled** (includes Caddy 2; no Prometheus/Grafana) | Auth, admission queue, CSRF, HMAC webhooks, fail-closed limits |

> Use `docker-compose.prod.yml` and `.env.prod.example` as the generic reproducible production deployment template.

## Known Limitations

- **Single-node architecture:** Runs single-node PostgreSQL 17 and Redis 7 (`appendonly yes`, `noeviction`) without HA failover, multi-region replication, or automated offsite backups.
- **Simulated payments only:** Browser checkout (`POST /api/demo/checkout`) and refund saga transitions are simulated; no real payment processor or money movement is integrated.
- **Local benchmark scope:** All throughput and latency measurements come from a single-host laptop Docker loopback stack, not multi-node or public internet production capacity.

## Documentation

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — seat state machine, DB invariants, waiting room, failure recovery
- [docs/BENCHMARKS.md](docs/BENCHMARKS.md) — burst & sustained methodology, raw tables, tradeoffs, caveats
- [docs/evidence/README.md](docs/evidence/README.md) — audited JSON/CSV benchmark & recovery snapshots
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — generic Compose deployment, backup/restore, troubleshooting
- [SECURITY.md](SECURITY.md) — production security checklist and built-in control inventory

## License

Rush's source code is available under the [MIT License](LICENSE).
