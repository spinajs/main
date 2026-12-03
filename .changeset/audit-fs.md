---
'@spinajs/audit-fs': minor
---

New package. `FsAuditMiddleware` records the file actions of the providers listed in `audit.fs.providers`: who, which provider and path, the action and its outcome (`ok`, `denied`, `failed`). `import '@spinajs/audit-fs'` registers it.
