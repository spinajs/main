---
"@spinajs/http-swagger": patch
---

An operation that reads an argument from the request (path, query, header, cookie, body, form, or a registered argument type) documents `400` as `$ref: '#/components/responses/BadRequest'`, because a value that fails its conversion, validation or hydrator answers 400. A `@response 400` in the JSDoc still wins. The manifest document (`@spinajs/openapi`) already did this.
