---
"@spinajs/http": major
"@spinajs/http-swagger": major
"@spinajs/compiler": minor
---

`@QueryField()`, `@BodyField()`, `@ParamField()` and `@HeadersField()` check a class with a `@Schema`: a request that fails the schema is refused with 400, and the action gets an instance of the class. Before, the action got the request part unchecked.

Breaking for a route that uses one of them with a `@Schema` class:

- The class needs a constructor that copies its data. Without one the instance is empty, and when the schema has `required` every request is refused with 400.
- Values are coerced to the types of the schema, unless `validation.coerceTypes` is off: `limit=5` is the number 5, `1e2` is 100, `0x10` is 16.
- A list in the query needs two or more values, or `validation.coerceTypes: 'array'`: `?tags=a` arrives as the text `a` and fails `type: 'array'`.
- A class for `@HeadersField()` with `additionalProperties: false` refuses almost every request. On a class for `@QueryField()` it also refuses a key that another argument of the route reads, such as `@Query() other`.
- The OpenAPI document has one query parameter per property of a `@QueryField()` class, instead of one JSON parameter.

New: `@BodyField({ required: true })` refuses a request without a body with 400. A request with `Content-Type: application/json` and `Content-Length: 0` counts as the body `{}`.
