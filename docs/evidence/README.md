# Verified Local Evidence Snapshots

This directory contains audited, secret-free raw outputs from local isolated Docker runs so benchmark and failure-recovery claims in [README.md](../../README.md), [BENCHMARKS.md](../BENCHMARKS.md), and [ARCHITECTURE.md](../ARCHITECTURE.md) are backed by reproducible artifacts without committing noisy ad-hoc `loadtest/results/` output.

All files were checked for secrets, credentials, tokens, emails, private/public VPS IPs, and local machine paths prior to inclusion.

| File | Source Runner | Date (UTC) | Description |
|---|---|---|---|
| [burst-benchmark-2026-12-25.json](burst-benchmark-2026-12-25.json) | `loadtest/run-benchmark.mjs` | `2026-12-25` | 12 synchronized burst runs (`STAMPEDE` / `HOT_SEAT`, 100/250 VUs, 3 strategies) + 100-VU webhook replay verification. Zero oversells, zero unexpected errors. |
| [sustained-benchmark-2026-12-26.json](sustained-benchmark-2026-12-26.json) | `loadtest/run-isolated-sustained.mjs` | `2026-12-26` | 12 rate-paced sustained runs (`SUSTAINED_MIXED` 35s / `SUSTAINED_HOT_SEAT` 30s, 8/24 VUs, 3 strategies) with PG/Redis deltas & container telemetry summaries. |
| [sustained-benchmark-2026-12-26.csv](sustained-benchmark-2026-12-26.csv) | `loadtest/run-isolated-sustained.mjs` | `2026-12-26` | Tabular summary of the 12 sustained runs above. |
| [failure-recovery-2026-12-26.json](failure-recovery-2026-12-26.json) | `loadtest/verify-failure-recovery.mjs` | `2026-12-26` | 5 real-container failure recovery scenarios: strict/degraded Redis outage, controlled backend `SIGKILL` post-commit outbox drain, concurrent signed duplicate webhooks, expired hold + late-payment refund saga. |

**Important caveat:** Every artifact here was measured on a single-host local laptop (`12` logical CPUs, `15.71 GiB` RAM, Docker Desktop over loopback). They are **not** production capacity benchmarks. Do **not** conflate synchronized hot-seat hold-attempt rejection rates (`1,830.22 req/s` = `1` win + `249` expected `409` conflicts) with sustained completed simulated booking rates (`6.78–6.80/s`).
