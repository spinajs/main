---
"@spinajs/authz-http": patch
---

`GET /authz/explain` audits who asked: the `explain` entry names the calling principal as `principal` and the explained one as `subject`, instead of naming only the explained principal. With `DbDecisionAudit`, run the `authz_audit.subject` migration of `@spinajs/authz-orm` first: until then the entry is written without `subject`.
