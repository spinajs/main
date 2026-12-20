---
"@spinajs/authz-orm": patch
---

Internal: `groupIds` of the resource ancestors moves to its own module, ancestors/group-ids.ts, so ancestors/lock.ts and ancestors/read.ts no longer import each other. No behaviour change.
