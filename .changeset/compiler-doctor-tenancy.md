---
"@spinajs/compiler": minor
---

`spinajs doctor` checks tenancy: TEN003 (a unique index of a row-mode tenant model without its tenant column), TEN004 (a route, schedule or job that declares no tenancy while the app has tenant models), TEN005 (an escape across tenants without a literal reason), TEN006 (a schema-mode tenant model on a dialect other than PostgreSQL or PGlite, or on PGlite without `Options.Shared`), TEN007 (`.acrossTenants()` on a schema-mode tenant model) and TEN009 (`TenantMiddleware` mounted in `http.routes.middlewares` with options the manifest cannot record). TEN006 and TEN007 are errors, the others warnings; `// spinajs-tenancy-ignore <code>: <reason>` silences one.
