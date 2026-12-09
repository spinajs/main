---
"@spinajs/http": major
"@spinajs/http-swagger": patch
---

The only `@Body()` argument typed `string`, `number`, `boolean` or `bigint` reads the key of its name, as a date does: `FromBody.readsValue()` answers `true` for these types. Before, a body without that key was handed whole to the argument, so a JSON object was refused by validation and a text body (XML, `text/plain`) reached a `string` argument as is. Now the argument is absent, and `@Body({ required: true })` answers 400. The OpenAPI document shows `{ "<name>": <value> }`, as the manifest already did. To take a whole text body, use `@FromXml()`, `@BodyField()` or `@RawBody()`. See "The only `@Body()` primitive reads its field" in the 4.0 upgrade guide.
