---
"@spinajs/http": major
"@spinajs/http-swagger": patch
---

The only `@Body()` argument typed `string`, `number`, `boolean` or `bigint` reads the key of its name, as a date does: `FromBody.readsValue()` answers `true` for these types. Before, a body without that key was handed whole to the argument. A JSON object was then refused by validation, and a text body (XML, `text/plain`) reached a `string` argument as is.

Now a `string`, `number` or `boolean` argument is absent when the key is missing, and `@Body({ required: true })` answers 400. A `bigint` argument with a missing key still answers 400, as it did before and as it does in the query. Send a bigint as a JSON string, because a JSON number loses digits beyond 2^53.

The OpenAPI document shows `{ "<name>": <value> }`, as the manifest already did. To take a whole text body, use `@FromXml()` or `@BodyField()`. See "The only `@Body()` primitive reads its field" in the 4.0 upgrade guide.
