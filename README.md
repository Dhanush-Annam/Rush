# Rush — High-Concurrency Ticket Booking & Reservation Platform

Event ticketing platform engineered around high-demand limited-release drops (BookMyShow / IRCTC Tatkal style). Built to demonstrate and **measure** concurrency control, idempotency, transactional outbox recovery, admission control, and tail latency under contention.

## Architecture

```text
Clients ──► Virtual Waiting Room (Redis ZSET + HMAC Admission Token)
               │
               ▼
         Reservation Service (Java 21 · Spring Boot 4.2 · Virtual Threads)
          ├── Fast-fail gate (optional Redis Lua strategy)
          ├── Source of truth (PostgreSQL 17 · fencing tokens · partial unique index)
          ├── Idempotency ledger (idempotency_keys)
          └── Transactional outbox (FOR UPDATE SKIP LOCKED)
               │
               ▼
         Ticket & Notification Workers ──► SSE Live Updates ──► React + TypeScript UI
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for state transitions, invariants, race-condition handling, and fault-injection design.

## Stack

- **Backend:** Java 21, Spring Boot 4.2, JDBC/JPA, Flyway, Micrometer Prometheus
- **Data:** PostgreSQL 17 (source of truth), Redis 7 (waiting room, rate limiting, optional fast-fail gate)
- **Frontend:** React 19, TypeScript, Vite (live seat map + Engineering Chaos Lab)
- **Observability & Load Testing:** Prometheus, Grafana, k6
- **Infrastructure:** Docker Compose (Nginx with SSE streaming support)

## Build Roadmap

- [x] **Phase 0:** Repository scaffold, Docker Compose (Postgres + Redis), architecture doc
- [x] **Phase 1:** Core booking engine (`V1` schema, fencing-token state machine, pluggable hold strategies, idempotency, payment simulator, transactional outbox + ticket worker, Testcontainers concurrency suite)
- [x] **Phase 2:** Virtual waiting room, HMAC admission tokens, Lua rate limiter, SSE live updates
- [x] **Phase 3:** Bounded Chaos/Simulation Orchestrator API + React/TypeScript seat map & Engineering Chaos Lab
- [x] **Phase 4:** Dockerfiles, Nginx SSE proxy, Prometheus + Grafana provisioning, k6 benchmark script
- [x] **Phase 5:** Production console (`V3`/`V4` schema, PBKDF2 auth, Organizer event CRUD, persistent `simulation_runs`, Ops & Ledger inspector, compensating refund saga, non-blocking Redis `SCAN`, MDC correlation logging, and 6-view React UI with QR boarding passes & Recharts)
- [x] **Phase 6:** Security & engineering hardening (`V5` `audit_logs` + operational indexes, centralized `AuthGuard` RBAC across Ops/Simulations/Queue Promote/Tickets, HMAC-SHA256 webhook signature verification, per-record JDBC savepoint outbox isolation, Redis connection-leak fix, `IdempotencyCleanupJob`, RFC 7807 ProblemDetail error hygiene, domain-separated secrets, nginx CSP/header inheritance fix, Compose healthchecks & loopback bindings, SPA History routing, `ErrorBoundary`, `ConfirmModal`, throttled SSE refreshes, unique SVG IDs, fast backend + frontend unit test suites, `SECURITY.md`, `CONTRIBUTING.md`, and 4-job GitHub Actions CI)

## Demo Accounts (Dev/Local Only)

Disabled automatically when running with `SPRING_PROFILES_ACTIVE=prod` (`rush.seed-demo-users: false`).

| Role | Email | Password | Capabilities |
|---|---|---|---|
| `ADMIN` | `organizer@rush.local` | `organizer123` | Create events, change event status, promote queue, inspect Ops/Ledger/Audit logs, run Chaos Lab |
| `USER` | `attendee@rush.local` | `rush1234` | Join queue, hold seats, pay, view/print own QR tickets |

## Production Profile

Activate strict mode with `SPRING_PROFILES_ACTIVE=prod` and unique random secrets (≥ 32 chars; startup refuses default/placeholder secrets):
- `RUSH_ADMISSION_SECRET`, `RUSH_SESSION_SECRET`, `RUSH_WEBHOOK_SECRET`, `RUSH_CORS_ORIGINS`
- Enforces Bearer auth & ownership checks (`rush.security.enforce-auth: true`)
- Enforces HMAC-SHA256 admission tokens on hold requests and `X-Rush-Signature` on payment webhooks
- Disables seeded demo accounts and chaos/fault-injection endpoints (`rush.chaos.enabled: false`)
- Tightens rate limiting (`30 req / 10s`), defaults to `REDIS_GATE_POSTGRES`, and enables structured ECS JSON logs
- Restricts actuator health details to authorized callers and blocks internal `/actuator/*` metrics on the Nginx edge proxy

See [SECURITY.md](SECURITY.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for full deployment and contributor standards.

## Quickstart

### Full Stack (Docker Compose)
```powershell
docker compose --profile full up -d --build
```
- **App (Seat Map + Chaos Lab):** http://localhost:3000
- **Backend API / Actuator:** http://localhost:8080/actuator/health
- **Prometheus:** http://localhost:9090
- **Grafana:** http://localhost:3001 (`admin` / `admin`)

### Local Dev Mode
```powershell
# 1. Start PostgreSQL & Redis
docker compose up -d

# 2. Run backend
cd backend
.\mvnw.cmd spring-boot:run

# 3. Run frontend
cd frontend
npm install
npm run dev
```

### Run Integration & Concurrency Tests (Testcontainers)
```powershell
cd backend
.\mvnw.cmd test
```

### Run k6 Benchmarks
```powershell
docker run --rm -i -v D:\Projects\Rush\loadtest:/scripts grafana/k6 run `
  -e STRATEGY=POSTGRES_CONDITIONAL -e SCENARIO=STAMPEDE -e VUS=300 /scripts/rush-benchmark.js
```

## Measured Benchmark Results (Warmed Local Stack)

Measured via `POST /api/simulations/run` (Java 21 virtual threads inside Docker Compose, PostgreSQL 17.11, Redis 7, HikariCP max pool `30`, single local host, warmed JVM). All runs verified **0 oversold seats** and exact ticket counts.

### 1,000 Virtual Users → 100 Seats (`STAMPEDE_ALL_SEATS`)

| Strategy | RPS | P50 (ms) | P95 (ms) | P99 (ms) | Holds | Rejected | Oversold |
|---|---:|---:|---:|---:|---:|---:|---:|
| `POSTGRES_CONDITIONAL` | 3,771 | 143.4 | 228.4 | 242.8 | 100 | 900 | **0** |
| `POSTGRES_PESSIMISTIC` | 4,865 | 116.0 | 176.8 | 189.6 | 100 | 900 | **0** |
| `REDIS_GATE_POSTGRES` | **7,696** | **43.7** | **81.8** | **105.7** | 100 | 900 | **0** |

### 300 Virtual Users → 1 Seat (`HOT_SEAT_CONTENTION`)

| Strategy | RPS | P50 (ms) | P95 (ms) | P99 (ms) | Holds | Rejected | Oversold |
|---|---:|---:|---:|---:|---:|---:|---:|
| `POSTGRES_PESSIMISTIC` | 2,503 | 61.0 | 109.1 | 113.1 | 1 | 299 | **0** |
| `POSTGRES_CONDITIONAL` | 5,380 | 30.8 | 47.1 | 49.6 | 1 | 299 | **0** |
| `REDIS_GATE_POSTGRES` | **16,399** | **8.8** | **10.1** | **11.0** | 1 | 299 | **0** |

### External HTTP Benchmarks (`grafana/k6`, 300 VUs → 100 Seats)

End-to-end over HTTP (Docker network → Spring MVC virtual threads → Redis Lua rate limiter → reservation engine → PostgreSQL 17 / Redis 7). Every run passed `held=100`, `conflict=200`, `oversold=0`.

| Strategy | HTTP RPS | Median (ms) | P90 (ms) | P95 (ms) | Held | Conflicts | Oversold |
|---|---:|---:|---:|---:|---:|---:|---:|
| `POSTGRES_CONDITIONAL` | 535 | 325.1 | 403.3 | 410.1 | 100 | 200 | **0** |
| `POSTGRES_PESSIMISTIC` | 598 | 267.9 | 310.3 | 346.5 | 100 | 200 | **0** |
| `REDIS_GATE_POSTGRES` | **752** | **251.7** | **277.3** | **293.1** | 100 | 200 | **0** |

### Fault-Injection Verification
- **Duplicate Webhooks (`DUPLICATE_WEBHOOKS`, 100 seats × 5x concurrent copies):** 100 confirmed, 400 idempotency replays, 100 tickets, **0 oversold**.
- **Post-Commit Crash (`CRASH_AFTER_COMMIT`, 50 seats):** 50 simulated post-commit HTTP 500s recovered cleanly via idempotent retry + transactional outbox, 50 tickets, **0 oversold**.
- **Outbox Mid-Dispatch Crash (Testcontainers):** Ticket inserted before simulated worker crash leaves outbox row `PENDING`; subsequent worker drain completes cleanly with **1 ticket** and `PUBLISHED` status.

### Key Engineering Findings
1. **Why Redis pre-gating wins sharply under bursts:** `REDIS_GATE_POSTGRES` achieved **2.0×–6.6× higher in-process RPS** (**+41% end-to-end HTTP RPS** in k6) and sharply lower P95/P99 latency by shedding losing contention before it waits on the 30-connection HikariCP pool — while PostgreSQL remains the authoritative source of truth if Redis fails.
2. **Conditional `UPDATE` vs. `SELECT ... FOR UPDATE` nuance:** On single hot-seat contention, `POSTGRES_CONDITIONAL` was **1.7×–2.1× faster** than `POSTGRES_PESSIMISTIC` because it avoids holding a row lock across a round-trip. On distributed 1,000-VU stampedes, PostgreSQL row locking still outperformed the single-round-trip CTE under local pool saturation (`max_pool_size=30`).

