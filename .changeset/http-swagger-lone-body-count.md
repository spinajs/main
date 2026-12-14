---
"@spinajs/http-swagger": patch
---

The OpenAPI builder counts only `@Body()` arguments when it decides whether the `@Body()` argument is the whole body, as `FromBody` does at run time. Take a route with one `@Body() order: Order` next to another body argument that is read by its key, such as `@AsModel('note') note: Note` of `@spinajs/orm-http`. It was documented with a field `order`, while the request reads the whole body into `order`. Its body is now `{ allOf: [<Order>, { type: 'object', properties: { note } }] }`. A root that is not an object, such as an array, is documented alone, because no request can carry the other fields next to it.
