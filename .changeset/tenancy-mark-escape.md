---
"@spinajs/manifest": minor
"@spinajs/compiler": minor
---

`TenancyEscape.kind` has a third value, `mark`: code outside `@spinajs/tenancy-orm` that writes the across-tenants mark of a query by hand (`Symbol.for('@spinajs/tenancy-orm:across')`, or `query.Context.tenancy`). `spinajs build` records such a write in `tenancy.escapes`, and `spinajs doctor` reports it as TEN008.
