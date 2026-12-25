# Running Rush: Local Interview Mode vs Public Live Resume URL

Rush is designed to run cleanly in **two separate modes** from the same repository:

| Mode | Command / File | Purpose | Chaos Lab | Auth / Webhook Mode |
|---|---|---|---|---|
| **Local Interview Demo** | `docker compose --profile full up -d --build` ([docker-compose.yml](../docker-compose.yml)) | Full live demo on your laptop with warm JVM benchmarks, Chaos Lab, fault injection, Prometheus, and Grafana | Enabled | Relaxed dev defaults + seeded `organizer@rush.local` / `attendee@rush.local` |
| **Public Live Resume URL** | `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build` ([docker-compose.prod.yml](../docker-compose.prod.yml)) | Safe HTTPS deployment on a small VPS for recruiters to browse and register | **Disabled** (`false`) | `SPRING_PROFILES_ACTIVE=prod`, `enforce-auth=true`, `seed-demo-users=false`, automatic Let's Encrypt TLS via Caddy |

---

## 1. Local Interview Mode (Your Laptop)

```powershell
# Use POSTGRES_PORT=5433 if local port 5432 is already in use on Windows
$env:POSTGRES_PORT=5433
docker compose --profile full up -d --build
```

- App: `http://localhost:3000`
- Backend health: `http://localhost:8080/actuator/health`
- Prometheus: `http://localhost:9090`
- Grafana: `http://localhost:3001`

Follow [INTERVIEW_DEMO_SCRIPT.md](INTERVIEW_DEMO_SCRIPT.md) for the 5-minute walkthrough.

---

## 2. Public Live Resume URL (Single VPS, ~10 Minutes)

### Recommended Hosting
A single **2 vCPU / 4 GB RAM Linux VM** (Hetzner CX22, DigitalOcean droplet, AWS EC2 with student credits, or GCP VM) running Ubuntu 24.04 + Docker Engine. Avoid sleeping free-tier app services because Java cold starts and tiny connection pools distort latency and break persistent Redis/Postgres demos.

### Step-by-Step Setup

1. **Point DNS:** Add an `A` record (`rush.yourdomain.com` → your VPS public IP).
2. **Open firewall ports:** Allow only TCP `22` (SSH), `80`, and `443`. Never open `5432`, `6379`, or `8080`.
3. **Clone & configure secrets on the VPS:**
   ```bash
   git clone <your-repo-url> /opt/rush
   cd /opt/rush
   cp .env.prod.example .env.prod
   ```
   Generate 4 unique secrets with `openssl rand -hex 32` and fill in `RUSH_DOMAIN`, `POSTGRES_PASSWORD`, `RUSH_ADMISSION_SECRET`, `RUSH_SESSION_SECRET`, and `RUSH_WEBHOOK_SECRET`.

   > **Important choice for recruiters testing checkout in the browser:**
   > - For **strict production** (server-to-server Stripe/Razorpay webhooks): keep `RUSH_ADMISSION_ENFORCE=true` and `RUSH_ENFORCE_WEBHOOK_SIGNATURE=true`.
   > - For a **public UI-driven resume sandbox** (where a visitor registers and clicks the simulated `Confirm & pay` button directly from their browser): set `RUSH_ADMISSION_ENFORCE=false` and `RUSH_ENFORCE_WEBHOOK_SIGNATURE=false` in `.env.prod`. Authentication (`RUSH_ENFORCE_AUTH=true`), rate limiting, CORS origin lock, `RUSH_CHAOS_ENABLED=false`, and `RUSH_SEED_DEMO_USERS=false` remain strictly enforced.

4. **Launch with automatic HTTPS:**
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
   docker compose -f docker-compose.prod.yml ps
   ```
   Caddy automatically provisions and renews a Let's Encrypt TLS certificate for `https://$RUSH_DOMAIN`.

5. **Verify live deployment:**
   ```bash
   curl -I https://rush.yourdomain.com
   curl -s https://rush.yourdomain.com/api/stats/overview
   curl -i https://rush.yourdomain.com/actuator/prometheus   # must return 403
   ```

### Updating Later
```bash
cd /opt/rush
git pull
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
```

### Backups
```bash
docker exec rush-prod-postgres pg_dump -U rush rush | gzip > backup-$(date +%F).sql.gz
```
