---
"@spinajs/manifest": minor
"@spinajs/compiler": minor
---

`TenancyEscape.kind` has a third value, `mark`: code outside `@spinajs/tenancy-orm` that uses the across-tenants mark of a query by hand (the key `Symbol.for('@spinajs/tenancy-orm:across')`, a read included, or an assignment to `query.Context.tenancy`). `spinajs build` records each such use in `tenancy.escapes`, and `spinajs doctor` reports it as TEN008.
