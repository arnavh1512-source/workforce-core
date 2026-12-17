# ADR-0008: Immutable versioned task outputs before full artifacts

**Status:** Accepted, planned (M2)

## Decision
Until shared artifacts arrive in M4, each task deliverable is stored as an immutable, versioned output row (task id, version, content, checksum, fence token of the writer, trust label). A correction creates a new version; nothing is overwritten. M4 generalises this into artifacts with owners, permissions and conflict detection. Verdicts (M4) bind to an output version.

## M0
Only `output_refs` (a size-capped JSON array) exists on tasks.
