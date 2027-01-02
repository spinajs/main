---
"@spinajs/authz-http": patch
---

`fields.neverRead` is applied to the request body of a route that another policy group admitted, also for a caller without a login, as documented. A reply filtered with `x-data-transform: authz-fields` loses the same fields there.
