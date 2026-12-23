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
