---
'@spinajs/orm': minor
---

`@Guarded()` marks a column or relation that `fill()` (and so the constructor, `create()`, `getOrCreate()`, `getOrNew()`, `update(data)` and orm-http model arguments) does not take from application data. `fill(data, { withGuarded: true })` takes it. The request JSON schema leaves guarded columns out.
