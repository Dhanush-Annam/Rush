# Security Policy

## Production Deployment Checklist

Before exposing Rush to untrusted traffic:

1. Activate strict mode with `SPRING_PROFILES_ACTIVE=prod`.
2. Provide three unique, cryptographically random secrets (>= 32 characters, high entropy):
   - `RUSH_ADMISSION_SECRET`
   - `RUSH_SESSION_SECRET`
   - `RUSH_WEBHOOK_SECRET`
   Startup explicitly fails closed on placeholder, weak, low-entropy, or reused secrets in strict/`prod` mode.
3. Keep `RUSH_SEED_DEMO_USERS=false`, `RUSH_CHAOS_ENABLED=false`, `RUSH_ENFORCE_AUTH=true`, `RUSH_ADMISSION_ENFORCE=true`, `RUSH_ENFORCE_WEBHOOK_SIGNATURE=true`, and `RUSH_RATE_LIMIT_FAIL_CLOSED=true` (enforced by `ProductionSecurityGuard`; startup refuses insecure overrides under `SPRING_PROFILES_ACTIVE=prod`).
4. Set `RUSH_CORS_ORIGINS` to your exact `https://` frontend origin(s) without wildcards, and set `RUSH_TRUSTED_PROXIES` strictly to your reverse-proxy CIDR(s).
5. Override `POSTGRES_PASSWORD`, `GRAFANA_ADMIN_USER`, and `GRAFANA_ADMIN_PASSWORD`.
6. Terminate TLS at a reverse proxy/load balancer that overwrites untrusted `X-Forwarded-For` headers (see [deploy/Caddyfile](deploy/Caddyfile)) and keep PostgreSQL, Redis, Prometheus, and Grafana bound to private networks.

## Built-in Security Controls

- **Passwords & tokens:** Salted PBKDF2-HMAC-SHA256 (120,000 iterations) with constant-time verification and timing-equalized login failures; distinct HMAC-SHA256 session tokens (`iss`, `iat`, `exp`, `jti`; 2h dev / 1h prod) and admission tokens bound to `(eventId, userId, exp)`.
- **Sessions & CSRF:** Browser sessions use `HttpOnly; SameSite=Lax; Path=/` cookies (`rush_session`, `Secure` in `prod`) with Redis `jti` revocation on `POST /api/auth/logout` (no `localStorage` auth tokens). `Authorization: Bearer` headers remain supported for API/test clients and take precedence over cookies. State-changing cookie requests under `/api/` require both an `Origin`/`Referer` match and a constant-time double-submit `X-CSRF-Token` header matching `rush_csrf` (`CsrfProtectionFilter`).
- **SSE & edge limits:** Bounded best-effort SSE hub (`EventStreamHub`) with 5m default emitter lifetime, global/per-IP/per-event/tracked-event caps, unknown-event rejection, rate-limited connects, and slow-client eviction (clients refetch authoritative state on reconnect). Enforces 128 KB Nginx body cap, 16 KB webhook raw body cap, 16 KB header limit, multipart disabled, bounded timeouts, paginated `GET /api/events`, and TTL/capacity caps on Redis queue and rate-limit keys.
- **Authorization & payments:** Centralized RBAC (`AuthGuard`) requires `ADMIN` for event lifecycle, `/api/ops/**`, `/api/simulations/**`, and queue promotion; `POST /api/demo/checkout` enforces strict self-ownership (simulated, no real charges) and is separate from the HMAC-SHA256 signed server-to-server webhook (`POST /api/payments/webhook`, `X-Rush-Signature: t=<epoch>,v1=<hex>`, 5-minute replay tolerance).
- **Proxy trust & throttling:** `ClientIpResolver` resolves `X-Forwarded-For` right-to-left only when the direct peer matches `RUSH_TRUSTED_PROXIES` (defaults to empty in `application-prod.yml`, failing closed to `remoteAddr`). `docker-compose.prod.yml` trusts loopback and RFC1918 networks (`127.0.0.1/32,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`), assuming backend/frontend ports stay unpublished and Caddy overwrites client `X-Forwarded-For` at the edge; narrow `RUSH_TRUSTED_PROXIES` to the proxy subnet CIDR if untrusted workloads share a private network. Login throttling is independent per IP and account, and Redis abuse limiting fails closed in `prod`.
- **Audit & headers:** Immutable `audit_logs` trail for privileged actions, plus `CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `HSTS` over HTTPS, and `Cache-Control: no-store` on sensitive API responses.

## Reporting a Vulnerability

Do not open public issues for security vulnerabilities. Report privately to the repository maintainers with reproduction steps and impact details.
