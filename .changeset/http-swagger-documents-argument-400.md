---
"@spinajs/http-swagger": patch
---

An operation that reads an argument from the request (path, query, header, cookie, body, form, or a registered argument type) documents `400` as `$ref: '#/components/responses/BadRequest'`, because a value that fails its conversion, validation or hydrator answers 400. A `@response 400` in the JSDoc and a 400 a route middleware documents (idempotency) still win. `@UserAgent()` and `@Referer()` add none; a `@FromModel` key read from the body adds it. The first JSDoc `@response <code>` text describes a standard response component (`BadRequest`, `Unauthorized`, `Forbidden`, ...) even when an earlier operation registered it with the built-in text, for example the `401`/`403` of `@Access`. The manifest document (`@spinajs/openapi`) already implied this 400.
