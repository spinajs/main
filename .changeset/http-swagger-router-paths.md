---
"@spinajs/http-swagger": patch
---

Without a manifest, the OpenAPI document shows a route at the path the router answers at: `@Get('/')` under `@BasePath('/')` is `/`, before `//`, and a trailing slash of a route path is dropped.
