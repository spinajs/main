---
"@spinajs/compiler": patch
---

The build is restored: two merges had left `@spinajs/compiler` without an import and with a removed helper, so it did not compile. Quoted `resource` and `allowAnonymous` keys of `@Access` / `@SocketAccess` options are read as before.
