---
"@spinajs/compiler": patch
"@spinajs/openapi": patch
---

Route arguments are recorded as `@spinajs/http` registers them: `@RequestStream()` has the kind `RequestStreamArg` and travels as the whole body, `@ContentDigest()` has the kind `ContentDigestArg` and travels as the `content-digest` header (required only with `{ required: true }`), `@Cookie()` carries its `{ type: 'string' }` schema, and an argument with `@Type(Class)` or `@Type(Number | String | Boolean | BigInt)` is described by that type. Both stream and digest were "not sent" before, so generated clients and the OpenAPI document change for such routes; `@spinajs/openapi` documents a request stream as an `application/octet-stream` body.
