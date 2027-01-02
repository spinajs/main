---
"@spinajs/authn-http": major
---

The answers and error bodies of the authn routes are `@Schema` classes, like the request bodies. `AUTHN_HTTP_SCHEMAS` and `AuthnHttpSchemaProvider` are removed: `DtoSchemaProvider` of `@spinajs/validation` serves the same schemas under the same names, so the OpenAPI document does not change and `@response 403 {AuthnError}` in a controller of your app still works. Code that read a schema from the table calls `getRegisteredSchema('AuthnError')` of `@spinajs/validation`.
