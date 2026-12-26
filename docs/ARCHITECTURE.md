# Rush Architecture

## Request & Edge Topology

```text
Browser / API Client
  │  HTTPS (TLS edge, HSTS, overwrites X-Forwarded-For / X-Real-IP / X-Forwarded-Proto)
  ▼
Caddy 2 (ports 80/443 in prod; internal TLS in local strict test)
  │  HTTP reverse proxy (flush_interval -1 for SSE)
  ▼
Nginx 1.27 (frontend container)
  ├── Static React 19 SPA (/assets/ cached immutable + CSP/security headers)
  ├── /api/events/{id}/stream  ──► backend:8080 (SSE, proxy_buffering off, 360s read timeout)
  ├── /api/                    ──► backend:8080 (128 KB body cap, timeouts)
  ├── /actuator/health*        ──► backend:8080 (public probes only)
  └── /actuator/*              ──► 403 Forbidden (metrics scraped internally)
  ▼
Spring Boot 4.2 Backend (Java 21 · virtual threads · non-root user)
  ├── PostgreSQL 17 (private network; authoritative source of truth)
  └── Redis 7       (private network; waiting room, rate limiter, revocation, optional seat gate)
```

Browser checkout uses `POST /api/demo/checkout` (authenticated, rate-limited, ownership-checked, simulated — no real charges). Server-to-server payment confirmation uses `POST /api/payments/webhook` with strict HMAC-SHA256 verification (`X-Rush-Signature`, 5-minute replay tolerance) in `prod`.

---

## Core Design Principle

**PostgreSQL is the single source of truth for seat ownership.**  
Redis is strictly a fast-path layer for waiting-room queuing, rate limiting, and optional contention shedding. Even if Redis restarts, loses keys, or suffers transient partitions, PostgreSQL invariants mathematically prevent double-booking and double ticket issuance.

---

## Seat State Machine & Fencing Tokens

Every seat row tracks its current lock state plus a monotonic `version` and an opaque `hold_token` (fencing token):

```text
  AVAILABLE ──(hold)──► HELD ──(confirm with matching hold_token & unexpired)──► BOOKED
      ▲                  │
      │                  ├──(explicit release with matching hold_token)
      └──────────────────┴──(expiry reaper when held_until < now())
```

### Why `hold_token` matters (Expiry / Late-Payment Race)
1. User A holds seat `S1` -> receives `hold_token = T1`, `held_until = t0 + 120s`.
2. User A starts payment. Payment gateway is slow and confirms at `t0 + 125s`.
3. Meanwhile at `t0 + 121s`, User B atomically acquires expired seat `S1` -> receives `hold_token = T2`.
4. User A's payment callback arrives with `T1`. The confirmation `UPDATE` checks:
   ```sql
   WHERE id = :seatId
     AND status = 'HELD'
     AND hold_token = :token
     AND held_until >= now()
   ```
5. `0` rows updated. User B keeps `S1`. User A's payment is recorded as `REFUND_REQUIRED` and a `PAYMENT_REFUND_REQUESTED` outbox event is written atomically. **Zero oversells.**

---

## Database Invariants (`V1__init_schema.sql`)

| Invariant | Enforcement |
|---|---|
| Unique seat codes per event | `UNIQUE (event_id, seat_code)` on `seats` |
| Valid state & non-null hold metadata | `CHECK` constraints on `seats` |
| At most one confirmed reservation per seat | Partial unique index `uq_confirmed_reservation_per_seat` on `reservations (seat_id) WHERE status = 'CONFIRMED'` |
| At most one ticket per seat | `UNIQUE (event_id, seat_id)` on `tickets` |
| At most one ticket per reservation | `UNIQUE (reservation_id)` on `tickets` |
| Exact-once logical effect of retried webhooks/requests | `PRIMARY KEY (scope, idempotency_key)` on `idempotency_keys` |
| Zero duplicate payment capture records per provider ref | `UNIQUE (provider_payment_id)` on `payments` |

---

## Pluggable Seat Hold Strategies

See [BENCHMARKS.md](BENCHMARKS.md) for measured local comparison data (`loadtest/run-benchmark.mjs` and the maintained k6 script `loadtest/rush-benchmark.js`).

1. **`POSTGRES_CONDITIONAL`** *(default)* — single atomic conditional `UPDATE ... RETURNING` against `seats`. Minimizes lock hold duration and eliminates a separate `SELECT ... FOR UPDATE` round-trip.
2. **`POSTGRES_PESSIMISTIC`** — explicit `SELECT ... FOR UPDATE` followed by validation and `UPDATE`. Serves as a textbook baseline for measuring lock-contention latency.
3. **`REDIS_GATE_POSTGRES`** — atomic Redis Lua fast-fail gate (`SET NX PX` per seat) that sheds losing bursts before they hit HikariCP, followed by the same PostgreSQL conditional `UPDATE` as final authority.

---

## Transactional Outbox & Recovery

Booking confirmation writes:
1. `seats` -> `BOOKED`
2. `reservations` -> `CONFIRMED`
3. `payments` -> `SUCCEEDED`
4. `outbox_events` -> `PENDING` (`RESERVATION_CONFIRMED`)

all inside **one local PostgreSQL transaction**.

Background workers claim batches safely across multiple instances using:
```sql
SELECT id, event_type, aggregate_id, payload, attempts
FROM outbox_events
WHERE status = 'PENDING'
  AND next_attempt_at <= now()
ORDER BY id
LIMIT :batchSize
FOR UPDATE SKIP LOCKED
```

If a worker crashes mid-processing:
- Transaction rolls back -> row stays `PENDING`.
- Or if processing commits the ticket and crashes before marking the outbox row `PUBLISHED` -> retry hits `INSERT ... ON CONFLICT (reservation_id) DO NOTHING`, so delivery is **at-least-once** and side effects are **idempotent**.

---

## Virtual Waiting Room & Admission Control

1. Users call `POST /api/events/{id}/queue/join` -> executed via an atomic Redis Lua script (`JOIN_SCRIPT`) that checks for an existing admission token, preserves any existing waiting rank (self-healing `active_events` membership), or appends the user with a strict monotonic sequence score (`INCR rush:queue:{eventId}:seq` + `ZADD NX`).
2. Arrival ordering is defined strictly by Redis sequence assignment at execution time on the single Redis instance, never by client wall-clock timestamps. Re-joining while `WAITING` or `ADMITTED` is idempotent.
3. Promotion reads FIFO head candidates, signs short-lived **HMAC-SHA256 admission tokens** bound to `(eventId, userId, exp)` in Java, and commits removal (`ZREM`), token storage with TTL (`SET ... EX`), `admitted_count` increment (only for newly admitted users), and conditional `active_events` cleanup (`SREM` only when `ZCARD == 0`) inside a single atomic Redis Lua script (`PROMOTE_COMMIT_SCRIPT`).
   - **Crash before Lua commit:** candidates remain untouched in FIFO order with no lost users or phantom `admitted_count`.
   - **Crash after Lua commit:** promoted users are already durably `ADMITTED` in Redis with valid tokens and accurate counters, discoverable via `GET /api/events/{id}/queue/status`.
   - **Concurrent promoters:** head-first score validation aborts losing scripts without popping/overwriting and retries from the current FIFO head.
   - **Caveat:** single-node Redis persistence (`appendonly yes` in production compose) is not Raft-replicated across a node crash before AOF fsync; PostgreSQL remains the sole authority for seat ownership, and issued HMAC tokens stay valid until `exp`.
4. Hold endpoints verify the token signature, expiration, and event/user match before acquiring any DB connection — preventing queue bypass.
5. Per-user active hold caps prevent hoarding / denial-of-inventory attacks.

---

## Failure Recovery Semantics & Verified Evidence

Rush separates **fail-closed** security/control paths from **degraded** fast-path optimizations when Redis is unavailable:

| Path | Behavior During Redis Outage | HTTP / Code | Why |
|---|---|---|---|
| Strict auth/login rate limiting (`RateLimiterService.checkStrict`) | **Fail closed** | `503 RATE_LIMIT_UNAVAILABLE` | Prevents brute-force bypass during outage |
| Session revocation (`SessionRevocationService`) | **Fail closed** (when `rateLimitFailClosed=true`) | `503 AUTH_REVOCATION_UNAVAILABLE` | Logged-out tokens must never silently reactivate |
| Waiting room (`WaitingRoomService`) | **Fail closed** | `503 QUEUE_UNAVAILABLE` (or `503 AUTH_REVOCATION_UNAVAILABLE` on authenticated routes in strict mode) | Preserves FIFO ordering & avoids leaking `500` |
| Auto-promote scheduler | **Skips tick cleanly** | Warning logged | Avoids noisy stacktraces; resumes automatically on reconnect |
| Redis fast-fail seat gate (`REDIS_GATE_POSTGRES`) | **Degrades / fails open to PostgreSQL** | `201` / `409` from PG conditional `UPDATE` | PostgreSQL remains sole ownership authority; zero oversells |
| SSE Redis Pub/Sub bridge (`EventStreamHub`) | **Degrades to local broadcast** | In-process SSE only | SSE is best-effort; clients refetch authoritative state |

### Verified Local Failure Recovery Results (2026-12-26)

Executed against isolated local Docker containers (PostgreSQL 17, Redis 7 with AOF, Spring Boot backend) via [`loadtest/verify-failure-recovery.mjs`](../loadtest/verify-failure-recovery.mjs) (audited snapshot: [`docs/evidence/failure-recovery-2026-12-26.json`](evidence/failure-recovery-2026-12-26.json)):

- **Strict Redis stop/start outage:** `/actuator/health` returned `503 DOWN`; `login` → `503 RATE_LIMIT_UNAVAILABLE`, `auth/me` & authenticated `queue/join` → `503 AUTH_REVOCATION_UNAVAILABLE`, public `queue/stats` → `503 QUEUE_UNAVAILABLE`. Earlier AOF-persisted `WAITING` entry survived restart (`position=1`). Recovered in **`395.24 ms`** after `docker start`.
- **Degraded Redis stop/start outage (`REDIS_GATE_POSTGRES`):** `ops/system` reported `redisUp=false`; 20 concurrent hot-seat contenders produced **1 win (`201`), 19 conflicts (`409`), 0 unexpected errors**, PG `HELD=1`, `oversold=0`. Recovered in **`1,187.98 ms`** after `docker start`.
- **Backend SIGKILL (`docker kill`) at controlled post-commit boundary:** With `RUSH_OUTBOX_ENABLED=false` on container A, a signed webhook committed `seat=BOOKED`, `reservation=CONFIRMED`, `payment=SUCCEEDED`, `outbox=PENDING`, `tickets=0`. Container A was hard-killed (`docker kill`), and replacement container B (`RUSH_OUTBOX_ENABLED=true`, `500ms` poll) reached readiness in **`7,230.76 ms`** and drained the outbox (`PUBLISHED`, `tickets=1`, `payments=1`) in **`7,613.50 ms`** from start (`8,227.13 ms` from kill). **Boundary caveat:** controlled persisted boundary — proves durable PG commit and automatic replacement-worker recovery, *not* arbitrary kernel panic or disk-corruption resilience.
- **Concurrent signed duplicate webhooks (strict HMAC-SHA256):** `10/10` concurrent same-`Idempotency-Key` replays and `5/5` concurrent different-key / same-`providerPaymentId` replays returned `200 replayed=true`; tampered signature → `401 WEBHOOK_SIGNATURE_INVALID`, expired timestamp → `401 WEBHOOK_SIGNATURE_EXPIRED`, conflicting outcome → `422 IDEMPOTENCY_KEY_REUSED`; DB invariants `payments=1`, `outbox=1`, `tickets=1`.
- **Expired hold recovery & late-payment refund saga:** With `10s` TTL and `1s` reaper, Redis seat gate existed while held and was deleted after reap (`2,200 ms` lag after expiry; seat `AVAILABLE`, reservation `EXPIRED`). Late User A signed payment after User B reacquired the seat transitioned `REFUND_REQUIRED` → outbox `PAYMENT_REFUND_REQUESTED` (`PUBLISHED`) → `REFUNDED`, while User B received the sole ticket (`tickets=1`).

---

## Fault Injection (Local / Demo Mode)

Fault simulation is disabled in `prod` (`RUSH_CHAOS_ENABLED=false`) and enforced server-side:
- `POST /api/simulations/run` (`ADMIN` only): `scenario` (`STAMPEDE_ALL_SEATS`, `HOT_SEAT_CONTENTION`, `PAYMENT_FAILURES`, `DUPLICATE_WEBHOOKS`, `CRASH_AFTER_COMMIT`), `paymentFailurePercent` (`0`–`100`), and `duplicateWebhookFactor` (`1`–`10`).
- `POST /api/payments/webhook`: `crashAfterCommit` (boolean; rejected when `rush.chaos.enabled=false`).
- Expired-hold / late-payment refund races are exercised externally via `loadtest/verify-failure-recovery.mjs` using a short hold TTL and a delayed signed callback.
