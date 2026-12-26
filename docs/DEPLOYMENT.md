# Deploying Rush

Rush runs from the same repository in two explicit modes:

| Mode | Compose File | Purpose | Security & Demo Posture |
|---|---|---|---|
| **Local development** | [`docker-compose.yml`](../docker-compose.yml) | Loopback stack (`127.0.0.1`) with Prometheus, Grafana, and optional concurrency lab | Relaxed defaults, seeded demo users enabled |
| **Production profile** | [`docker-compose.prod.yml`](../docker-compose.prod.yml) | HTTPS deployment behind Caddy + Nginx (`SPRING_PROFILES_ACTIVE=prod`) | Auth, CSRF, admission queue, HMAC webhooks, and fail-closed rate limits enforced; seeded users and chaos routes disabled |

> **Simulated payments only:** Browser checkout (`POST /api/demo/checkout`) handles no real cards or money. Set `RUSH_DEMO_CHECKOUT_ENABLED=false` to allow only HMAC-signed server-to-server `POST /api/payments/webhook` callbacks.

## Quick Local Stack

```bash
docker compose --profile full up -d --build
```

Loopback ports: App `3000`, Backend `8080`, Prometheus `9090`, Grafana `3001`. Override `POSTGRES_PORT` or `REDIS_PORT` if `5432`/`6379` are already bound locally.

## Generic Production Deployment

### Prerequisites
- Linux host (baseline: 2 vCPU / 4 GB RAM) with Docker Engine and Docker Compose + BuildKit.
- Domain DNS `A` (and optional `AAAA`) record pointing to the host.
- Firewall allowing inbound TCP `22`, `80`, and `443` only; keep `5432`, `6379`, `8080`, `9090`, and `3001` unpublished.

### Setup & Launch

1. Clone the repository and create your environment file outside version control:
   ```bash
   cp .env.prod.example .env.prod
   chmod 600 .env.prod
   ```
2. Populate `RUSH_DOMAIN` and generate **four distinct** 32+ byte random secrets with `openssl rand -hex 32` for `POSTGRES_PASSWORD`, `RUSH_ADMISSION_SECRET`, `RUSH_SESSION_SECRET`, and `RUSH_WEBHOOK_SECRET`. `ProductionSecurityGuard` refuses startup if secrets are weak, reused, or missing, or if insecure overrides are set.
3. Validate configuration and start:
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.prod config -q
   docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build --wait
   ```
   Caddy ([`deploy/Caddyfile`](../deploy/Caddyfile)) terminates TLS, overwrites `X-Forwarded-For`, and disables response buffering for SSE (`flush_interval -1`).

### Post-Deploy Checks

```bash
curl -fsS "https://${RUSH_DOMAIN}/actuator/health"
curl -fsS "https://${RUSH_DOMAIN}/api/stats/overview"
curl -s -o /dev/null -w "%{http_code}\n" "https://${RUSH_DOMAIN}/actuator/prometheus"  # expect 403
```

Confirm `/api/stats/overview` reports `enforceAuth: true`, `admissionEnforced: true`, `webhookSignatureEnforced: true`, `chaosEnabled: false`, and `demoUsersSeeded: false`.

## Backup, Restore & Rollback

```bash
# Backup PostgreSQL
docker exec rush-prod-postgres pg_dump -U rush rush | gzip > "rush-$(date +%F-%H%M).sql.gz"

# Restore (stop backend first so writes do not race the restore)
docker compose -f docker-compose.prod.yml stop backend
gunzip -c rush-YYYY-MM-DD-HHMM.sql.gz | docker exec -i rush-prod-postgres psql -U rush -d rush
docker compose -f docker-compose.prod.yml start backend
```

Before upgrading, back up PostgreSQL and retain the previous image tags (or commit SHA). If a Flyway migration is not backward-compatible, stop `backend`, restore the pre-upgrade dump, and start the prior images.

## Operations & Known Limits

- **Metrics & logs:** Nginx blocks `/actuator/prometheus` externally (`403`); scrape metrics only from a private network or SSH tunnel. In `prod`, logs emit structured ECS JSON with `X-Request-Id` and rotate via `json-file` (`10m` x `3`).
- **Failure behavior:** Redis outages fail closed (`503`) on strict auth/queue routes while seat ownership stays intact in PostgreSQL. Backend restarts automatically drain `PENDING` outbox rows with idempotent inserts (`ON CONFLICT DO NOTHING`); exhausted `FAILED` rows can be replayed via `POST /api/ops/outbox/{id}/replay` (`ADMIN`).
- **Single-node boundaries:** Default Compose runs single-node PostgreSQL 17 and Redis 7 (`appendonly yes`, `noeviction`) without HA failover or offsite backups; configure external monitoring and offsite backups for real production traffic.

## CI/CD Workflows

No remote CI or automated deployment is configured by default.

- **CI (`.github/workflows/ci.yml`):** Runs backend unit and Testcontainers integration tests, frontend typecheck/tests/build/audit, local and generic production Compose validation (including fail-closed missing-secret checks), image builds, and isolated Playwright E2E tests. Requires no private deployment files.
- **CD (`.github/workflows/cd.yml`):** Disabled by default (`ENABLE_GHCR_PUBLISH` and `ENABLE_PRODUCTION_DEPLOY` unset). Publishing immutable GHCR images and deploying via a forced-command SSH operator hook remain inactive until you configure repository variables, protected `production` environment secrets, and a separately provisioned server operator script.
