# Rush Architecture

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

## Pluggable Seat Hold Strategies (Benchmarked with k6)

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

1. Users call `POST /api/events/{id}/queue/join` -> pushed into a Redis sorted set (`ZADD queue:{eventId} <seq> <userId>`).
2. A promoter releases fixed capacity batches per tick so downstream booking traffic stays bounded.
3. Admitted users receive a short-lived **HMAC-SHA256 signed admission token** bound to `(eventId, userId, exp)`.
4. Hold endpoints verify the token signature, expiration, and event/user match before acquiring any DB connection — preventing queue bypass.
5. Per-user active hold caps prevent hoarding / denial-of-inventory attacks.

---

## Fault Injection (Engineering Demo Mode)

Fault flags are scoped to simulation runs / explicit headers so normal traffic stays clean:
- `fail_payment_rate` (e.g. `0.20` for 20% payment failures)
- `crash_after_payment_commit` (simulates process/worker crash between commit and response/outbox)
- `duplicate_webhook_count` (replays identical payment callbacks concurrently)
- `late_payment_delay_ms` (triggers the hold-expiry vs. late-payment refund race)
