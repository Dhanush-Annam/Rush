# Running & Deploying Rush

Rush runs in two explicit modes from the same repository:

| Mode | Command / Compose File | Purpose | Chaos Lab & Demo Users | Security Posture |
|---|---|---|---|---|
| **Local Dev / Interview Demo** | `docker compose --profile full up -d --build` ([docker-compose.yml](../docker-compose.yml)) | Full local stack bound to `127.0.0.1` with warm benchmarks, Chaos Lab, fault injection, Prometheus, and Grafana | Enabled (`RUSH_CHAOS_ENABLED=true`, `RUSH_SEED_DEMO_USERS=true`) | Relaxed dev defaults for local testing and `loadtest/run-benchmark.mjs` |
| **Strict Production Deployment** | `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build` ([docker-compose.prod.yml](../docker-compose.prod.yml)) | Public HTTPS deployment on an existing VPS behind Caddy + Nginx | **Disabled** (`false`, locked by `ProductionSecurityGuard`) | `SPRING_PROFILES_ACTIVE=prod`: auth, CSRF cookies, waiting-room admission, HMAC webhook verification, and fail-closed rate limiting strictly enforced; simulated checkout only (`POST /api/demo/checkout`, no real funds) |

---

## Verification Boundary (What Is Tested vs Untested)

- **Verified locally (2026-12-25):** Real Docker builds (`backend` and `frontend`), local Compose stack, and strict Compose edge (`Caddy tls internal` → `Nginx` → `prod backend` → `PostgreSQL 17` + `Redis 7`) using synthetic secrets and no external domain.
- **Untested:** Deployment to an actual public VPS with real DNS, public ports `80`/`443`, and Let's Encrypt ACME certificate issuance. Execute the verification steps below on your VPS after deployment.

---

## 1. Local Quickstart (One Command)

```powershell
# Optional if port 5432 is already occupied on your machine:
# $env:POSTGRES_PORT=5433
docker compose --profile full up -d --build
```

Local loopback-only endpoints:
- **App (Seat Map + Console):** `http://localhost:3000`
- **Backend Health:** `http://localhost:8080/actuator/health`
- **Prometheus:** `http://localhost:9090`
- **Grafana:** `http://localhost:3001` (`admin` / `rush_local_grafana_change_me` by default)

Build optimization note: `backend/Dockerfile` uses a single Maven package layer with a BuildKit cache mount (`rush-maven-cache`), `-Dmaven.test.skip=true`, defensive `mvnw` LF normalization, and bounded Maven resolver timeouts instead of `dependency:go-offline`. `frontend/Dockerfile` uses a BuildKit npm cache mount (`rush-npm-cache`).

Follow [INTERVIEW_DEMO_SCRIPT.md](INTERVIEW_DEMO_SCRIPT.md) for a 5-minute walkthrough.

---

## 2. Production VPS Deployment Runbook

### Prerequisites

- Existing Linux VPS (recommended baseline: **2 vCPU / 4 GB RAM**, Ubuntu 24.04 LTS or equivalent) with Docker Engine + Docker Compose v2/v5 (BuildKit enabled).
- A domain name with an `A` (and optional `AAAA`) DNS record pointing to the VPS public IP.
- Host firewall allowing inbound TCP `22` (SSH), `80`, and `443` only. Keep `5432`, `6379`, `8080`, `9090`, and `3001` closed externally (in `docker-compose.prod.yml`, only `caddy` publishes ports `80` and `443`).
- Clear disclosure awareness: browser checkout on Rush is **simulated only** (`POST /api/demo/checkout`, no card processing, no real funds). Set `RUSH_DEMO_CHECKOUT_ENABLED=false` if you only want server-to-server HMAC-signed `POST /api/payments/webhook` callers.

### Initial Setup

1. **Clone and configure environment:**
   ```bash
   git clone <your-repo-url> /opt/rush
   cd /opt/rush
   cp .env.prod.example .env.prod
   chmod 600 .env.prod
   ```

2. **Generate unique secrets (minimum 32 chars, distinct values):**
   ```bash
   openssl rand -hex 32   # run separately for POSTGRES_PASSWORD, RUSH_ADMISSION_SECRET, RUSH_SESSION_SECRET, RUSH_WEBHOOK_SECRET
   ```
   Fill in `RUSH_DOMAIN`, `POSTGRES_PASSWORD`, `RUSH_ADMISSION_SECRET`, `RUSH_SESSION_SECRET`, and `RUSH_WEBHOOK_SECRET` in `.env.prod`. Never commit `.env.prod`.

   `docker-compose.prod.yml` interpolates required variables with `:?`, and `ProductionSecurityGuard` refuses to start under `SPRING_PROFILES_ACTIVE=prod` if:
   - any signing secret is missing, shorter than 32 chars, placeholder/low-entropy, or reused across slots,
   - `RUSH_CORS_ORIGINS` contains wildcards or non-`https://` origins, or
   - auth, admission enforcement, HMAC webhook verification, fail-closed rate limiting, `cookie-secure`, chaos-off, or demo-user-seeding-off flags are overridden insecurely.

3. **Validate Compose config and exposed ports before starting:**
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.prod config -q
   docker compose -f docker-compose.prod.yml --env-file .env.prod ps
   ```

4. **Build and launch:**
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build --wait
   ```
   Caddy serves `{$RUSH_DOMAIN}` from [deploy/Caddyfile](../deploy/Caddyfile) and provisions/renews public TLS certificates automatically via ACME once DNS resolves and ports `80`/`443` reach the host.

### Post-Deploy Health & Security Checks

```bash
curl -fsS -I "https://${RUSH_DOMAIN}" | grep -iE "strict-transport-security|content-security-policy|x-frame-options|x-content-type-options"
curl -fsS "https://${RUSH_DOMAIN}/actuator/health"
curl -fsS "https://${RUSH_DOMAIN}/api/stats/overview"
curl -s -o /dev/null -w "%{http_code}\n" "https://${RUSH_DOMAIN}/actuator/prometheus"  # must print 403
```

Confirm in `/api/stats/overview` that:
- `enforceAuth: true`
- `admissionEnforced: true`
- `webhookSignatureEnforced: true`
- `chaosEnabled: false`
- `demoUsersSeeded: false`

### Metrics & Logging

- **Metrics exposure:** `frontend/nginx.conf` allows only `/actuator/health`, `/actuator/health/liveness`, and `/actuator/health/readiness` through the edge proxy and returns `403` for all other `/actuator/*` paths (including `/actuator/prometheus`). To scrape Prometheus metrics on a VPS, attach a private monitoring container to the internal Docker network or tunnel over SSH — never publish `/actuator/prometheus` publicly.
- **Structured logging:** Under `SPRING_PROFILES_ACTIVE=prod`, the backend emits ECS JSON logs (`logging.structured.format.console: ecs`) with request correlation IDs (`X-Request-Id`). All containers use `json-file` log rotation (`max-size: 10m`, `max-file: 3`).
  ```bash
  docker compose -f docker-compose.prod.yml logs -f --tail 100 backend caddy
  ```

### Backup & Restore (PostgreSQL)

Take a backup before upgrades and on a regular cron schedule:

```bash
# Backup (compress to a restricted directory outside the repo)
docker exec rush-prod-postgres pg_dump -U rush rush | gzip > /opt/rush-backups/rush-$(date +%F-%H%M).sql.gz
```

Restore into the PostgreSQL container (verify against a disposable test database first):

```bash
# Stop backend so no writes race the restore
docker compose -f docker-compose.prod.yml stop backend
gunzip -c /opt/rush-backups/rush-YYYY-MM-DD-HHMM.sql.gz | docker exec -i rush-prod-postgres psql -U rush -d rush
docker compose -f docker-compose.prod.yml start backend
```

Redis holds ephemeral waiting-room queues, rate-limit windows, admission-token copies, and fast-fail seat gates (`appendonly yes`, `noeviction`). PostgreSQL remains the authoritative source of truth for seats, reservations, payments, outbox events, and tickets.

### Failure Recovery Runbook

| Failure | Expected System Behavior | Operator Recovery Action |
|---|---|---|
| **Redis container stops / restarts** | Strict `prod` fails closed (`503 RATE_LIMIT_UNAVAILABLE` on login/checkout, `503 AUTH_REVOCATION_UNAVAILABLE` on auth checks, `503 QUEUE_UNAVAILABLE` on public queue endpoints). `/actuator/health` reports `503 DOWN`. Seat ownership in PG is unaffected. | Restart Redis (`docker compose ... start redis`), verify `/actuator/health` returns `UP` and `ops/system` reports `redisUp=true`. Verified locally: AOF queue entries survive restart and recovery completed in `~0.4s–1.2s`. |
| **Backend process crashes (SIGKILL / OOM)** | In-flight transactions roll back cleanly. Any already-committed checkout keeps `seat=BOOKED`, `reservation=CONFIRMED`, `payment=SUCCEEDED`, and `outbox_events=PENDING`. | Container restarts (`unless-stopped`). Scheduled `OutboxWorker` (`500ms` poll) automatically drains `PENDING` rows with `ON CONFLICT DO NOTHING`. Verify zero stuck rows via `GET /api/ops/outbox?status=FAILED`. |
| **Stuck/exhausted `FAILED` outbox rows** | After `maxAttempts` (`5`), rows move to `status='FAILED'` for inspection. | Resolve root cause, then call `POST /api/ops/outbox/{id}/replay` (ADMIN) to reset to `PENDING`. |
| **Duplicate or delayed payment webhooks** | Replays matching `Idempotency-Key` or `providerPaymentId` return `200 replayed=true`; conflicting payloads return `422`. Late payments on expired/reacquired seats trigger `REFUND_REQUIRED` → compensating outbox `REFUNDED`. | No manual seat fix needed; inspect `GET /api/ops/payments` for `REFUND_REQUIRED` / `REFUNDED` reconciliation. |

To reproduce the local isolated multi-container failure recovery verification (never touches running demo containers):

```powershell
docker buildx build --load -t rush-backend:phasef ./backend
node loadtest/verify-failure-recovery.mjs
```

### Upgrades & Rollback

Tag current working images before pulling changes so rollback does not wait on a rebuild:

```bash
cd /opt/rush
PREV_TAG="rollback-$(date +%F-%H%M)"
docker tag rush-backend:latest "rush-backend:${PREV_TAG}" 2>/dev/null || true
docker tag rush-frontend:latest "rush-frontend:${PREV_TAG}" 2>/dev/null || true

# Back up PostgreSQL first (Flyway migrations run automatically on startup)
docker exec rush-prod-postgres pg_dump -U rush rush | gzip > "/opt/rush-backups/pre-upgrade-${PREV_TAG}.sql.gz"

git pull --ff-only
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build --wait
```

If an upgrade fails health checks:
1. Check `docker compose -f docker-compose.prod.yml logs --tail 100 backend frontend caddy`.
2. Check out the previous git commit (`git checkout <previous-sha>`), re-run `up -d --build --wait`.
3. If a Flyway schema migration ran and is not backward-compatible with the previous binary, stop `backend` and restore the pre-upgrade `pg_dump` backup before starting the previous release.

---

## 3. Troubleshooting

| Symptom | Likely Cause | Fix |
|---|---|---|
| `required variable ... is missing a value` on Compose start | Missing `.env.prod` or omitted `--env-file .env.prod` | Copy `.env.prod.example` to `.env.prod`, fill in all required variables, pass `--env-file .env.prod`. |
| Backend exits immediately in `prod` with `IllegalStateException` | Weak, placeholder, reused, or short secret; or `http://` / wildcard `RUSH_CORS_ORIGINS`; or overridden security flag | Generate 3 unique secrets via `openssl rand -hex 32`, set `RUSH_CORS_ORIGINS` to `https://<domain>`, and remove any insecure override. |
| Port `5432` or `6379` already in use locally | Existing host Postgres/Redis or prior Compose stack | Set `$env:POSTGRES_PORT=5433` (and `$env:REDIS_PORT=6380`) before `docker compose --profile full up -d --build`. |
| Caddy fails ACME certificate issuance on VPS | DNS `A` record not propagated or firewall blocking TCP `80`/`443` | Verify `dig +short $RUSH_DOMAIN`, open TCP `80`/`443`, inspect `docker compose -f docker-compose.prod.yml logs caddy`. |
| `403 CSRF_TOKEN_INVALID` on mutating API calls | Missing `Origin`/`X-CSRF-Token` header on cookie-authenticated POST/PATCH/DELETE | Browser SPA attaches `X-CSRF-Token` from `rush_csrf` automatically; API/curl callers should use `Authorization: Bearer <token>` or include matching `Origin` + `X-CSRF-Token`. |
| Seat updates stop streaming in browser | Proxy buffering SSE response | Verify Caddy keeps `flush_interval -1` and Nginx keeps `proxy_buffering off` on `~ ^/api/events/[^/]+/stream$`. |
| Slow first Docker backend build | Cold Maven download inside container | Ensure BuildKit is enabled (`DOCKER_BUILDKIT=1`, default on Docker 23+); subsequent rebuilds reuse the `rush-maven-cache` mount. |

---

## 4. Known Limits

- **Simulated payments only:** No real payment gateway integration, PCI scope, or real money movement exists.
- **Single-node PostgreSQL & Redis:** Production Compose runs one PostgreSQL 17 and one Redis 7 container without HA failover or Raft replication; Redis AOF persistence is single-node.
- **SSE is best-effort:** Clients refetch authoritative state on reconnect; seat ownership and ticket issuance are never carried solely over SSE.
- **No external alerting configured out of the box:** Prometheus and Grafana are provisioned in local `docker-compose.yml` only (`--profile full`); VPS alerting/uptime monitors must be attached by the operator.
