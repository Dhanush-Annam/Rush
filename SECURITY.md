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

- Salted PBKDF2-HMAC-SHA256 password hashing (120,000 iterations) with constant-time comparison and timing-equalized login failures.
- Distinct HMAC-SHA256 session tokens (`iss` strictly required, `iat`, `exp`, `jti`, configurable shorter TTL: 2h dev / 1h prod) and waiting-room admission tokens bound to `(eventId, userId, exp)`.
- Browser sessions use `HttpOnly; SameSite=Lax; Path=/` cookies (`rush_session`, plus `Secure` enforced in `prod`) with `POST /api/auth/logout` revoking the token's `jti` in Redis until natural expiry (no `localStorage` auth tokens; legacy entries are cleared on load). Explicit `Authorization: Bearer` headers remain supported for API/test/load-test clients and always take precedence over cookies.
- State-changing cookie-authenticated requests under `/api/` require both an `Origin`/`Referer` match against the target host (or explicit CORS origin) and a constant-time double-submit `X-CSRF-Token` header matching the `rush_csrf` cookie (`CsrfProtectionFilter`).
- Bounded best-effort SSE hub (`EventStreamHub`): finite emitter lifetime (5m default), global/per-IP/per-event/tracked-event limits, unknown event ID rejection, rate-limited connection attempts, atomic add/remove cleanup, and non-blocking bounded async dispatch with slow-client eviction. Clients refetch authoritative state on reconnect (SSE is never durable delivery).
- HTTP & edge resource bounds: 128 KB Nginx body cap, 16 KB webhook raw body cap, 16 KB header limit, multipart disabled, bounded Tomcat/Nginx timeouts, paginated `GET /api/events`, bounded query/field lengths, and TTLs + capacity caps on waiting-room and rate-limit Redis keys.
- Centralized RBAC (`AuthGuard`) requiring `ADMIN` for event lifecycle management, `/api/ops/**`, `/api/simulations/**`, and queue promotion, plus strict self-ownership checks for `POST /api/demo/checkout`.
- Separate authenticated, rate-limited simulated checkout (`POST /api/demo/checkout`, server-derived payment metadata, no fault flags, no real charges) from the HMAC-SHA256 signed server-to-server webhook (`POST /api/payments/webhook`, `X-Rush-Signature: t=<epoch>,v1=<hex>`, 5-minute replay tolerance).
- Trusted-proxy right-to-left `X-Forwarded-For` resolution (`ClientIpResolver`), independent per-IP and per-account login throttling, and fail-closed Redis abuse limiting in `prod`.
  - **Proxy trust boundary:** `ClientIpResolver` ignores forwarding headers unless the direct socket peer matches `RUSH_TRUSTED_PROXIES`. In `application-prod.yml`, `trusted-proxies` defaults to empty (fails closed to `remoteAddr`). In `docker-compose.prod.yml`, only loopback and RFC1918 private networks (`127.0.0.1/32,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`) are trusted, which relies on backend/frontend ports staying unpublished on the host and Caddy overwriting client-supplied `X-Forwarded-For` at the TLS edge. If untrusted workloads share a private Docker network, narrow `RUSH_TRUSTED_PROXIES` to the exact proxy subnet CIDR.
- Immutable `audit_logs` trail for privileged actions.
- Security headers (`CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `HSTS` over HTTPS, `Cache-Control: no-store` on sensitive API responses).

## Reporting a Vulnerability

Do not open public issues for security vulnerabilities. Report privately to the repository maintainers with reproduction steps and impact details.
