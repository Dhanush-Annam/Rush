# Security Policy

## Production Deployment Checklist

Before exposing Rush to untrusted traffic:

1. Activate strict mode with `SPRING_PROFILES_ACTIVE=prod`.
2. Provide unique cryptographically random secrets (>= 32 characters):
   - `RUSH_ADMISSION_SECRET`
   - `RUSH_SESSION_SECRET`
   - `RUSH_WEBHOOK_SECRET`
   Startup explicitly refuses placeholder/dev secrets in strict mode.
3. Keep `RUSH_SEED_DEMO_USERS=false`, `RUSH_CHAOS_ENABLED=false`, `RUSH_ENFORCE_AUTH=true`, and `RUSH_ENFORCE_WEBHOOK_SIGNATURE=true` (defaults in `application-prod.yml`).
4. Set `RUSH_CORS_ORIGINS` to your exact frontend origin(s).
5. Override `POSTGRES_PASSWORD`, `GRAFANA_ADMIN_USER`, and `GRAFANA_ADMIN_PASSWORD`.
6. Terminate TLS at a reverse proxy/load balancer in front of Nginx and keep PostgreSQL, Redis, Prometheus, and Grafana bound to private networks.

## Built-in Security Controls

- Salted PBKDF2-HMAC-SHA256 password hashing (120,000 iterations) with constant-time comparison and timing-equalized login failures.
- Domain-separated HMAC-SHA256 session tokens (`iss`, `iat`, `exp`, `jti`) and waiting-room admission tokens bound to `(eventId, userId, exp)`.
- Centralized RBAC (`AuthGuard`) requiring `ADMIN` for event lifecycle management, `/api/ops/**`, `/api/simulations/**`, and queue promotion.
- Ownership verification for ticket and reservation endpoints in strict mode (`rush.security.enforce-auth=true`).
- Optional/enforced HMAC-SHA256 payment webhook verification (`X-Rush-Signature: t=<epoch>,v1=<hex>`) against the exact raw body with a 5-minute replay tolerance window.
- Redis Lua rate limiting on reservation holds and authentication endpoints.
- Immutable `audit_logs` trail for privileged actions.
- Security headers (`CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `HSTS` over HTTPS, `Cache-Control: no-store` on sensitive API responses).

## Reporting a Vulnerability

Do not open public issues for security vulnerabilities. Report privately to the repository maintainers with reproduction steps and impact details.
