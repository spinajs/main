---
'@spinajs/audit-orm': patch
---

`ReadAuditMiddleware` is registered with `@Injectable(QueryMiddleware, { when })`. Its `when` accepts a select that carries a model, once any read rule is declared (`@AuditReads` or `registerAuditReads`). Inserts, updates, deletes, truncates, schema builders and selects without a model no longer build or hold it. It does not filter on the queried model, because a select of a model without a rule can join or populate an audited table. Declare read rules before the first select is built: a select built while no rule existed, or a clone of one, is not audited. The hook keeps its own checks, so a subclass registered without `when` (`DI.register(MyMiddleware).as(QueryMiddleware)`) still records only selects that carry a model.
