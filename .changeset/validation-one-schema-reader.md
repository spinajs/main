---
"@spinajs/validation": patch
"@spinajs/http-swagger": patch
"@spinajs/authz-http-admin": patch
"@spinajs/orm-http": patch
---

`schemaOfClass()` returns `undefined` for a function without a prototype, such as an arrow function; before, it threw a `TypeError` without a message. The OpenAPI document and `@Relation` read a class's `@Schema` with it too.
