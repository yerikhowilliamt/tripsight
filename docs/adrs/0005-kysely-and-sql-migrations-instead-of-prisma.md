# ADR-0005: Kysely and SQL migrations instead of Prisma

## Status
Accepted — 2026-12-02

## Context
The author's earlier projects (Kasync, Workaholyx) use Prisma. TripSight's database work differs from theirs:

- tables range-partitioned by month;
- bulk loading with `COPY` through a staging table;
- `INSERT … ON CONFLICT` with conditional `DO UPDATE … WHERE`;
- PostGIS geometry columns and GiST indexes;
- rollup rebuilds written as set-based SQL;
- index tuning proven with `EXPLAIN ANALYZE`.

Prisma has no support, or only limited support, for partition DDL, `COPY`, conditional upserts and PostGIS types. Each of those would need raw SQL anyway.

## Decision
Data access uses **Kysely**, a type-safe SQL query builder, on the `pg` driver, with its `sql` template for statements the builder cannot express. Bulk loads use `pg-copy-streams`. Migrations are SQL, run by Kysely's own `Migrator`, and kept in `packages/db`. There is no ORM.

## Alternatives Considered
- **Prisma (the author's usual tool):** fast for CRUD and familiar, but most of TripSight's important SQL would bypass it through `$queryRaw`, which loses the type safety that is the reason to use it. It also has no partition-aware migrations.
- **Drizzle ORM:** better SQL coverage than Prisma, but it still models tables as ORM schemas, and partition and PostGIS work would still be custom.
- **Raw `pg` with hand-written types:** maximum control, but no compile-time check that queries match the schema.

## Consequences
Positive:
- Every SQL feature the project depends on is available and visible in the code. Reviewers see the real query, so the performance story is explainable.
- It differs deliberately from the author's earlier projects, which shows SQL depth beyond an ORM.

Negative / Risks:
- More SQL to write and review by hand. Schema types must be kept in step with migrations, through a code generator or by hand. Which one is decided in the first schema task.
- Learning curve: Kysely is new to the author.
- Adding Kysely, `pg` and `pg-copy-streams` is a dependency change that needs approval when the first task introduces it.
