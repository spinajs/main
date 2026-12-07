---
'@spinajs/audit-orm': patch
---

`ReadAuditMiddleware` is registered with `@Injectable(QueryMiddleware, { when })`. Its `when` accepts a select that carries a model. Inserts, updates, deletes, truncates, schema builders and selects without a model no longer build or hold it. It does not filter on the queried model, because a select of a model without a rule can join or populate an audited table. While no read rule is declared (`@AuditReads` or `registerAuditReads`), the hook still returns at once after the select runs, so a rule registered after a select was built applies to it. The hook keeps its own checks, so a subclass registered without `when` (`DI.register(MyMiddleware).as(QueryMiddleware)`) still records only selects that carry a model.
