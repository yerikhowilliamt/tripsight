# ADR-0009: A Contabo VPS first, Oracle Always Free later

## Status
Proposed — 2026-12-04

## Context
ADR-0007 put production on an Oracle Always Free Ampere VM, with a small Hetzner VPS as the fallback. Two facts changed on 2026-12-04:
- Oracle's sign-up refuses virtual payment cards, and no other card is available yet. A physical card is ordered; its arrival date is not known.
- No host can be paid for before about 2026-12-30.

The live capture must run in production before operating day 2027-01-01 starts. January 2027 is the only month whose archive arrives before the launch deadline, and the success metric "at least one complete month reconciled" needs that whole month of Observations (PRD §7, A-2).

Contabo accepts PayPal. Its Cloud VPS 20 offers about 6 vCPU, 12 GB RAM and a 100 GB disk for at most about EUR 10 a month. These figures come from third parties and are checked at purchase.

## Decision
Production starts on a **Contabo Cloud VPS 20**, paid with PayPal, from about 2026-12-30. It runs the Docker Compose stack of ADR-0007: PostgreSQL 17 + PostGIS, Redis, `api`, `worker`, Caddy and Grafana Alloy, with the web app on Vercel Hobby. ADR-0007's self-hosted Compose model stands; this ADR replaces only its choice of host and fallback.

Images are built for `linux/amd64` only. If an Oracle Always Free sign-up succeeds later, `linux/arm64` images are added and the stack moves there by backup and restore, at a quiet hour for the trains. The stack holds nothing specific to either provider, so the move is a copy of the deploy files and a restore.

## Alternatives Considered
- **Wait for Oracle Always Free:** EUR 0, but the sign-up cannot succeed before the physical card arrives, at an unknown date. A date after 2026-12-31 would miss January 2027, the only month that can be reconciled before the deadline.
- **Hetzner (ADR-0007's fallback):** in the EU and simple to run, but its sign-up also needs a payment card, so it is not available by 2026-12-30 either.
- **Free or paid PaaS:** rejected in ADR-0007, for reasons that still hold.

## Consequences
Positive:
- The capture can run from about 2026-12-30, before operating day 2027-01-01.
- The host needs no payment card.
- The move to Oracle is a full restore from a real backup, which proves the backup in practice.

Negative / Risks:
- Cost: at most about EUR 10 a month until the move, where ADR-0007 planned EUR 0 (PRD NFR-7). The price is not verified.
- The disk is 100 GB, against an estimated 40–60 GB for the full dataset plus indexes (System Design §7). Whether to upgrade the plan or move first is decided before the archive backfill starts.
- amd64 instead of arm64: the development machine is arm64, so the images first run natively on the host. An arm64 build is needed before the move.
- The move costs a capture gap as long as the backup and restore. It is done at a quiet hour, and the gap shows in reconciliation like any feed outage (ADR-0008).
- After the move, Oracle's idle reclaim applies again (PRD OQ-5); a reclaim means moving back to a paid VPS the same way.
- Contabo's terms, the PayPal payment and the specifications (x86_64, 6 vCPU, 12 GB, 100 GB) are unverified until purchase.
- The host is still a single point of failure, as in ADR-0007.
