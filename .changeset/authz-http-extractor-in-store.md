---
"@spinajs/authz-http": patch
---

`AccessPolicy` runs the resource extractor of `@Access` in the request's store, as it runs the check: an extractor sees the scope a route middleware wrote there, such as the tenant `TenantMiddleware` of `@spinajs/tenancy-http` admits.
