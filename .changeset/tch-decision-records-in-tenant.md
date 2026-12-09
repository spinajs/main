---
"@spinajs/authz-orm": patch
---

Inside a tenant scope with `@spinajs/tenancy-orm` installed, `readDecisionRecord`, every replay read of a decision-log row and `GET /authz/decisions/:id/explain` now read only the records logged in that tenant instead of throwing `NotSupported`; another tenant's record, one logged across all tenants and one logged with no scope answer as an unknown id.
