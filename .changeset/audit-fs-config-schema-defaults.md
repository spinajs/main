---
"@spinajs/audit-fs": patch
---

`audit.fs.trail` (`'default'`), `audit.fs.providers` (`{}`) and a provider's `access` (`['read', 'share']`) take their defaults from the schema and the shipped config file; `fsAuditRules()` takes the typed `AuditFsConfig` section.
