# Rush — High-Concurrency Ticket Booking & Reservation Platform

Event ticketing backend engineered around high-demand limited-release drops (BookMyShow / IRCTC Tatkal style). Built to demonstrate and **measure** concurrency control, idempotency, transactional outbox recovery, admission control, and tail latency under contention.

## Architecture

```text
Clients ──► Virtual Waiting Room (Redis ZSET + HMAC Admission Token)
               │
               ▼
         Reservation Service (Java 21 · Spring Boot · Virtual Threads)
          ├── Fast-fail gate (optional Redis Lua strategy)
          ├── Source of truth (PostgreSQL 17 · fencing tokens · partial unique index)
          ├── Idempotency ledger (idempotency_keys)
          └── Transactional outbox (FOR UPDATE SKIP LOCKED)
               │
               ▼
         Ticket & Notification Workers ──► SSE Live Updates
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for state transitions, invariants, race-condition handling, and fault-injection design.

## Stack

- **Backend:** Java 21, Spring Boot 4.2, Spring Data JPA / JDBC, Flyway, Micrometer Prometheus
- **Data:** PostgreSQL 17 (source of truth), Redis 7 (waiting room, rate limiting, optional fast-fail gate)
- **Frontend (planned):** React, TypeScript (seat map + engineering demo/chaos dashboard)
- **Observability & Load Testing (planned):** Prometheus, Grafana, k6
- **Infrastructure:** Docker Compose

## Build Roadmap

- [x] **Phase 0:** Repository scaffold, Docker Compose (Postgres + Redis), architecture doc
- [x] **Phase 1:** Core booking engine (`V1` schema, fencing-token state machine, pluggable hold strategies, idempotency, payment simulator, transactional outbox + ticket worker, Testcontainers concurrency suite)
- [x] **Phase 2:** Virtual waiting room, HMAC admission tokens, rate limiting, SSE live updates
- [ ] **Phase 3:** React + TypeScript seat map & live engineering demo / chaos dashboard
- [ ] **Phase 4:** k6 benchmarks comparing locking strategies, Prometheus/Grafana dashboards, README results table

## Quickstart (Phase 0/1)

```powershell
# 1. Start PostgreSQL & Redis
docker compose up -d

# 2. Run backend
cd backend
.\mvnw.cmd spring-boot:run
```

Run integration & concurrency tests (requires Docker running for Testcontainers):
```powershell
cd backend
.\mvnw.cmd test
```
