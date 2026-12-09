---
"@spinajs/http-swagger": patch
---

The OpenAPI builder counts only `@Body()` arguments when it decides whether the `@Body()` argument is the whole body, as `FromBody` does at run time. A route with one `@Body() order: Order` next to another body argument, such as `@BodyField()`, was documented with a field `order`, while the request reads the whole body into `order`. Its body is now `{ allOf: [<Order>, { type: 'object', properties: { <the other arguments> } }] }`.
