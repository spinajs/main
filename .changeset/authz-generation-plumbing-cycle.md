---
"@spinajs/authz": patch
---

Internal: the engine's `logAt` moves to engine/support/log.ts (support/plumbing.ts re-exports it), so cache/generation.ts and support/plumbing.ts no longer import each other. No behaviour change.
