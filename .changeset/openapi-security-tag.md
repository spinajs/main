---
"@spinajs/manifest": minor
"@spinajs/compiler": minor
"@spinajs/openapi": minor
"@spinajs/http-swagger": patch
"@spinajs/http": patch
---

The OpenAPI document built from the manifest reads the `@security` JSDoc tag of a route, as the document built from JSDoc does. The compiler dropped the tag, and a `@Public` route always got `security: []`, so routes that check the session themselves, such as `POST /auth/logout` and `GET /auth` of `@spinajs/authn-http`, were documented as open. The manifest now records the tag as `doc.security` of the route. It wins over `@Public`; a route with `@Public` and no tag keeps `security: []`, `@AllowAnonymous` still opens the operation, and `@security []` does not open a route with `@Access`. A scheme missing from `securitySchemes` is left out, and the operation then keeps the document-wide security; the new option `warn` of `manifestToOpenApi()` is told once for each such name, and `@spinajs/http-swagger` logs it. The route documentation `@spinajs/http` reads from the manifest carries the tag too. Rebuild the manifest to record the tags. Only the document changes, not the access to any route.
