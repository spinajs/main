---
"@spinajs/authn-oidc": patch
---

The routes of `@spinajs/authn-oidc` read the query with `@QueryField()` of `@spinajs/http`. The OpenAPI document lists each query parameter of these routes. An `ArgInputFilter` of the app does not see this query any more, because `@QueryField()` runs no input filter. The checks of the values stay.
