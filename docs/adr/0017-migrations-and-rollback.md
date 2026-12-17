# ADR-0017: Migrations and rollback

**Status:** Accepted, implemented (M0)

## Decision
- Migrations are `NNNN_name.up.sql` / `NNNN_name.down.sql` pairs. A missing down file or a gap in version numbers is refused.
- Each step runs in its own transaction under an advisory lock.
- Up and down checksums are stored, so editing an applied migration is refused.
- Rollback plans: 0001's down drops schema `wf` (destroys data; back up first with `pg_dump -n wf`). 0002's down revokes every grant and role setting it made, but keeps the cluster-wide roles, because other databases on the cluster may use them.

## Tests
Up → down to zero → up gives an identical catalog. Migrations are idempotent. Edit detection works. A failing migration rolls back entirely and is not recorded. Two concurrent runners apply each migration exactly once.
