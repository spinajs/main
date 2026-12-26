---
"@spinajs/compiler": patch
---

`spinajs build` reads the key of a `token<T>()` constant of an installed package from the package's JavaScript instead of its declaration map, which published packages do not ship. The manifest holds the real key instead of `token:unresolved:…`, the warning `CMP005` is gone for such a token, and `spinajs doctor` may report `DI001`, `DI002` or `DI003` for it, which it skipped before; `DI001` also for a token that a package without a manifest fragment registers itself, although the app works. A bundled or CommonJS package still gives `CMP005`.
