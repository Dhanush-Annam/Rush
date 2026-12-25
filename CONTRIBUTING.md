# Contributing to Rush

## Prerequisites

- Java 21+
- Node.js 22+ & npm
- Docker (required for Testcontainers integration tests and full Compose stack)

## Local Development

```powershell
# Start PostgreSQL 17 and Redis 7
docker compose up -d

# Backend (port 8080)
cd backend
.\mvnw.cmd spring-boot:run

# Frontend (port 5173)
cd frontend
npm install
npm run dev
```

## Verification Commands

### Backend
```powershell
cd backend
.\mvnw.cmd test -Dtest="*UnitTest"   # Fast unit tests (no Docker needed)
.\mvnw.cmd test                       # Full Testcontainers integration + concurrency suite
```

### Frontend
```powershell
cd frontend
npm run lint
npm run typecheck
npm test
npm run build
```

## Engineering Standards

- **Correctness over speed:** PostgreSQL constraints and fencing tokens remain the single source of truth for seat ownership.
- **No silent errors:** Surface actionable error messages and correlate server failures via `X-Request-Id`.
- **Least privilege:** All administrative, operational, and fault-injection endpoints require authenticated `ADMIN` authorization and audit logging.
- **Meaningful commits:** Keep commits focused and scoped using Conventional Commits (`feat:`, `fix:`, `test:`, `chore:`, `docs:`).
