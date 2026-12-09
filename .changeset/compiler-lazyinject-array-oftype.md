---
"@spinajs/compiler": patch
---

`@LazyInject(Array.ofType(X))` on a `Promise<X[]>` property is recorded as a list injection (`array: true`), so `spinajs doctor` no longer reports DI001 for a lazy list that nothing registers. `@Autoinject`, `@LazyInject` and `@AutoinjectService` now read a list the same way: from the declared type or from an `Array.ofType(X)` token argument.
