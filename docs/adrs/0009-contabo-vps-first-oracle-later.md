# ADR-0009: A Contabo VPS first, Oracle Always Free later

## Status
Proposed — 2026-12-04

## Context
ADR-0007 put production on an Oracle Always Free Ampere VM, with a small Hetzner VPS as the fallback. Two facts changed on 2026-12-04:
- Oracle's sign-up refuses virtual payment cards, and no other card is available yet. A physical card is ordered; its arrival date is not known.
- No host can be paid for before about 2026-12-30.

The live capture must run in production before operating day 2027-01-01 starts. January 2027 is the only month whose archive arrives before the launch deadline, and the success metric "at least one complete month reconciled" needs that whole month of Observations (PRD §7, A-2).

Contabo is reported to accept PayPal, and its Cloud VPS 20 to offer about 6 vCPU, 12 GB RAM and a 100 GB disk for at most about EUR 10 a month. These are third-party claims; the project owner checks them before the purchase on 2026-12-30.

## Decision
Production starts on a **Contabo Cloud VPS 20**, paid with PayPal, from about 2026-12-30. It runs the Docker Compose stack of ADR-0007: PostgreSQL 17 + PostGIS, Redis, `api`, `worker`, Caddy and Grafana Alloy, with the web app on Vercel Hobby. ADR-0007's self-hosted Compose model stands; this ADR replaces only its choice of host and fallback.

Images are built for `linux/amd64` only. If an Oracle Always Free sign-up succeeds later, `linux/arm64` images are added and the stack moves there at a quiet hour for the trains. The move copies the deploy files, a full `pg_dump` of every table (not the nightly backup, which leaves out the archive) and the file cache of downloaded source files, then restores the dump and starts the stack; no source file is downloaded again. The stack holds nothing specific to either provider, so no other step depends on the host.

## Alternatives Considered
- **Wait for Oracle Always Free:** EUR 0, but the sign-up cannot succeed before the physical card arrives, at an unknown date. A date after 2026-12-31 would miss January 2027, the only month that can be reconciled before the deadline.
- **Hetzner (ADR-0007's fallback):** in the EU and simple to run, but its sign-up is reported to need a payment card too, so it is not counted on by 2026-12-30 either.
- **Free or paid PaaS:** rejected in ADR-0007, for reasons that still hold.

## Consequences
Positive:
- The capture can run from about 2026-12-30, before operating day 2027-01-01.
- The host needs no payment card.
- The move to Oracle is a full restore on a new host, which proves the restore path in practice.

Negative / Risks:
- Cost: at most about EUR 10 a month until the move, where ADR-0007 planned EUR 0 (PRD NFR-7). The price is not verified.
- The disk is 100 GB, against an estimated 40–60 GB for the full dataset plus indexes (System Design §7). Whether to upgrade the plan or move first is decided before the archive backfill starts.
- amd64 instead of arm64: the development machine is arm64, so the images first run natively on the host. An arm64 build is needed before the move.
- The move costs a capture gap from the moment the capture stops on the old host until it polls on the new one: the full dump, its copy and restore, and the copy of the file cache. With the full archive loaded this takes hours, not minutes (an estimate, measured before the move). It is done at a quiet hour, and the gap shows in reconciliation like any feed outage (ADR-0008).
- After the move, Oracle's idle reclaim applies again (PRD OQ-5); a reclaim means moving back to a paid VPS the same way if the old disk can still be read; otherwise it is a restore after a host loss (System Design §8).
- Contabo's terms, the PayPal payment and the specifications (x86_64, 6 vCPU, 12 GB, 100 GB) are unverified until the owner's check. If Contabo fails that check or the purchase fails, the same stack goes to another VPS provider that accepts PayPal, chosen during that check. If no host runs the capture before operating day 2027-01-01 starts, January 2027 cannot be reconciled in full before the deadline.
- The host is still a single point of failure, as in ADR-0007.
