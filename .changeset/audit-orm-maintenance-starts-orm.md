---
"@spinajs/audit-orm": patch
---

`shipAudit()`, `auditBacklog()` and `sealAudit()` start the `Orm` when nothing has started it. Before, a script or a command that called them first got `{ shipped: 0, failed: [] }`, an empty backlog or `{ sealed: 0, failed: [] }` while events were waiting. They now report the events that wait; `shipAudit()` and `auditBacklog()` reject, and `sealAudit()` lists the trail in `failed`, when the `Orm` cannot start.
