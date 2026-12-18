# ADR-0027: Real client data needs a sandbox

**Status:** Accepted. Startup check built (gate `sandbox_required`, observe). The sandbox itself is not built: it is a deployment decision for M1. Code: `src/core/sandbox.ts`, migration 0021, `domains/shopify-bi/src/console/test-runs.ts`.

## Context
Agents, tools and the credentials host share one Node process (README, security notes). So far that was acceptable: every source is a fake, every send is a fake, and no real client data exists. Once a client uploads a real export, or a live source is connected, a bug or a successful injection in that process could read other clients' files, the database password, or the host's credentials, and reach the network.

Process-level checks (permissions, taint, project scoping) limit what an agent can ask for. They do not limit what the process can do if code misbehaves. That needs an isolation boundary outside the process.

## Decision
1. **Real client data runs only inside an isolation boundary.** That means a container or VM that has:
   - no host mounts except its own working folder;
   - a network allowlist (the database, the model API, the configured sources and providers);
   - no host credentials;
   - a read-only root filesystem where possible.
   Credentials are resolved by the host per project (ADR-0024) and passed in at most per task.
2. **The code cannot prove isolation from the inside.** So it needs an attestation from the deployment: `WF_SANDBOX` set to one of `container`, `vm`, `gvisor` or `firecracker`. Container marker files (`/.dockerenv`, `/run/.containerenv`) are reported as hints only; they are easy to fake and say nothing about mounts or the network.
3. **Startup check:** gate `sandbox_required`. A runner with any real-data client (data source `export` or `live`) checks the attestation before it starts work.
   - Observe mode (now): a missing attestation is logged (`sandbox_required_observed`) and the runner starts.
   - Enforce mode: the runner refuses to start (`sandbox_required_refused`).
   - A missing gate row counts as enforce.
   - Clients with only fake or fixture data need nothing.
4. **Promotion step (a person):** before the first real client data, the owner deploys the sandbox, sets `WF_SANDBOX`, and promotes the gate: `SELECT wf.set_gate_mode('sandbox_required', 'enforce', '<deployment and date>')` as `wf_human`. This is a blocker on the M1 checklist.

## Not done, deliberately
- **No sandbox is built or chosen here.** The choice (Docker with seccomp, gVisor, Firecracker, a managed container service) depends on where the owner hosts it. Building one without real data to protect would be speculative.
- **No in-process sandboxing** (vm contexts, worker threads with permissions). These do not stop a determined escape. They would add complexity and false confidence.
- **Attestation is not verified cryptographically.** Anyone who can set environment variables on the host can lie. The check protects against forgetting, not against a malicious operator (out of scope, as in ADR-0025).

## Tests
`test/db/review-separation.test.ts` (add-on C):
- only known kinds are attested, and hints never count;
- no real-data client means no check;
- observe logs and starts;
- enforce refuses without an attestation and starts with one.
Mutation-checked: enforce never refusing, any value counting as attested, and hints dropped are all caught.
