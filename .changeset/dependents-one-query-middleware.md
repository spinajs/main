---
'@spinajs/intl-orm': major
'@spinajs/authz-orm': major
'@spinajs/audit-orm': major
'@spinajs/tenancy-orm': major
---

Their query middlewares implement only the hooks they use: the no-op `afterQueryCreation`, `beforeQueryExecution`, `afterQuery` and `modelCreation` methods of `IntlModelMiddleware`, `IntlQueryMiddleware`, `AccessFieldMiddleware`, `RowFieldsMiddleware`, `AccessListMiddleware`, `SubQueryMarksMiddleware`, `PastModelResourceWriteGuard`, `ReadAuditMiddleware` and `TenantScopeMiddleware` are removed. Per-query middlewares are added with `attachMiddleware()`.
