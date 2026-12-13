# ADR-0007: A self-hosted VM with Docker Compose instead of managed PaaS

## Status
Superseded by ADR-0009 — 2026-12-04

## Context
TripSight needs four things in production:
- an always-on worker that polls every 30 s;
- PostgreSQL with PostGIS, holding an estimated 40–60 GB (about 180M archive stops plus indexes);
- Redis for BullMQ;
- a small API.

The budget is EUR 0 per month, at most about EUR 5. A survey of free tiers on 2026-12-02 found:
- no PaaS that runs an always-on worker for free;
- free managed PostgreSQL limited to 0.5–1 GB, and in Render's case deleted 44 days after creation;
- free managed Redis with command or connection limits that BullMQ exceeds.

Oracle Cloud's Always Free tier includes an Ampere VM with 2 OCPU, 12 GB RAM and 200 GB of block storage.

## Decision
Production runs on an **Oracle Always Free Ampere VM**. One Docker Compose stack holds:
- PostgreSQL 17 + PostGIS, Redis, `api` and `worker`;
- Caddy, for TLS and reverse proxying;
- Grafana Alloy, which ships logs and metrics to Grafana Cloud Free.

The web app is deployed on Vercel Hobby. The same Compose file runs locally. The fallback host is a small Hetzner VPS running the identical stack, so the stack must contain nothing specific to Oracle.

## Alternatives Considered
- **Managed free tiers combined (Fly.io + Supabase or Neon + Redis Cloud):** about EUR 0–10 a month and less to operate. It lost because only aggregates would fit in 0.5–1 GB, the always-on worker exceeds Neon's compute hours, and every quota becomes a separate way to fail.
- **Paid PaaS (Render or Railway):** simple to run, but roughly USD 20–30 a month for a worker, a database of the needed size and persistent Redis. That is over budget.
- **A small paid VPS from the start (Hetzner):** predictable, and hosted in the EU, but it costs money that the free VM avoids. It is kept as the fallback. Its price has not been verified.

## Consequences
Positive:
- The full dataset is in production at no cost, so the performance claims are measured on real volume.
- Running PostgreSQL, Redis, TLS, backups and deploys is operations experience the author can talk about in interviews (roadmap phase 2 skills).
- Local and production environments are the same stack.

Negative / Risks:
- Patches, TLS renewal (automated by Caddy), backups and monitoring are the author's job.
- The VM is a single point of failure, with no high availability.
- Oracle can reclaim an Always Free instance that stays below its utilisation thresholds for 7 days. Ampere capacity can also be unavailable at sign-up. The Hetzner fallback must stay deployable.
- Backups need storage outside the VM. Only the data that cannot be rebuilt (observations, runs, reconciliation results) is backed up. The target is not decided yet.
