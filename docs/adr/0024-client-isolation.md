# ADR-0024: Client isolation

**Status:** Accepted. Implemented with fakes (migrations 0011 and 0013, engine, BI host).

## Decision
A client is a project. Every objective and task done for a client carries its id as `project_id`, written by the orchestrator or scheduler, never by a model.

- **Tools never take a client id.** Inputs are strict, so a `clientId` field is rejected. A tool reaches data only through `BiHost.forIdentity(ctx.identity)`, where `identity.projectId` is stamped by the engine from the claimed task's database row. An unknown project gets nothing.
- **Stored documents are project-scoped in the database.** Reports, rendered pages, PDFs, cost and quality logs and proposals are versioned, immutable `project_documents`. Every function (`document_put/get/list`) derives the project from the task the caller holds; there is no project parameter. Workers have no direct table access. Writes name the version they read (WF098 on conflict).
- **Shared artifacts are objective-scoped** (ADR-0022), and objectives belong to one project.
- **Approvals, tool costs, schedule runs and verdict reads** are all scoped to the caller's own objective or project in the database.
- **Credentials:** none exist in this build. Outbound providers are per client in the host, keyed by the same identity. In M1, real credentials must be resolved the same way, by the task's project and host-side, never passed to or chosen by a model.
- **Permissions:** each client's registry entry narrows what its tasks may do (ADR-0023).
- **Verification recomputes from the task's own client:** a report built from another client's data fails.
- **Scheduling:** one objective per client, schedule and period. `schedule_runs` is written in the same transaction as the objective, so restarts and concurrent schedulers cannot create a second one.

## Tests
- A read tool given another client's id is refused, and returns only its own client's records.
- One client's task cannot read another's documents, through tools or services. A worker cannot read the tables.
- Two clients' weekly reports run concurrently, each verified against its own data; one client's numbers fail against the other's.
- Mutation checks: dropping the project filter from `document_get`, or a host that ignores the identity, each makes the isolation tests fail.
