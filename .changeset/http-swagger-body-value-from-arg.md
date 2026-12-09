---
"@spinajs/http": patch
"@spinajs/http-swagger": patch
---

The OpenAPI builder asks the `FromBody` handler whether the only `@Body()` argument is read as one value, instead of keeping its own copy of that check. `FromBody.readsValue(param)` is now public, and `OpenApiBuilder` injects the handler as `BodyArg` (`@Autoinject(FromBody)`), so an application that registers its own handler `.as(FromBody)` gets a document that matches what its requests read. A builder created with `new` instead of through DI must set `BodyArg` itself.
