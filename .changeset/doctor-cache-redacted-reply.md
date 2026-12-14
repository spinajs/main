---
"@spinajs/compiler": minor
---

`spinajs doctor` gains `CACHE002` (warning): a route whose reply is redacted per caller (`@Access(…, { fields })`) and that is cached as `public` by `CacheControl`, or for a tenant or for everyone by `@ResponseCache`, or whose cache declaration has arguments the build cannot read.
