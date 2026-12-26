---
"@spinajs/util": patch
---

Inside the package, small copies of `Object.hasOwn`, `safeDecodeURIComponent()` and the default error rule of `PredicateBuilder` are gone, and the queue of the concurrency limiter is simpler. Behaviour is the same.
