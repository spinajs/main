---
"@spinajs/audit-orm": patch
---

`verify` explains a blanked payload only by an erasure record that covers its tenant. A record written inside a tenant explains that tenant's rows only; a record without a tenant, or written across tenants (`'*'`), explains every tenant's. Before, an erasure recorded inside `acme` explained a payload of the same subject or person blanked by hand in `globex`.
