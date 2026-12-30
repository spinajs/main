---
"@spinajs/cache-orm": patch
---

The refusals of `.cache()` name the application's line with `callSite()` of `@spinajs/util`: a frame of native code or of `Promise.all()`, which has no line, is skipped.
