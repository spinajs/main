---
"@spinajs/threading": patch
---

`delay()` and `rateLimit()` with an async callback are typed `Promise<T>` instead of `Promise<Promise<T>>`. The value at run time is the same.
