---
"@spinajs/authz-verify": patch
---

`isolated(type)` names the permissions it could not search. A permission whose resource type never lies under an object of `type` within `k` (a global `settings` type under `isolated('org')`) has nothing to search, and its `holds` used to read like a searched one. The verdict stays `holds` (`AZV007`). Its message, and the `AZV007` line, now end with `; settings:read: no settings lies under org up to k=2, so nothing was searched`. No exit code changes. The cost is one more solver call per permission and universe where `isolated` finds no model.
