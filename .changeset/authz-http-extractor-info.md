---
"@spinajs/authz-http": major
"@spinajs/http-swagger": minor
---

What a resource extractor declares about itself is its typed `info` property. `extractorInfo(extractor)` is replaced by `extractor.info` and `extractorType(extractor)` by `extractor.info?.type`; an extractor of your own may set `info` to give its resource type to the boot check and to the OpenAPI document.

`typedExtractor()` returns a new function and no longer writes on the one it is given. An extractor of `fromModel()` returns the unloaded model inside a wrapper, `{ instance }`, which `@Access` reads.

Update `@spinajs/authz-http` and `@spinajs/http-swagger` together: the resource of an operation comes from `info`.
