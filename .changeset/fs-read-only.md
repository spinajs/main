---
'@spinajs/fs': minor
---

`fsReadOnly`: a provider that reads from the provider its `provider` option names and refuses every write with `InvalidOperation`. `ReadOnlyFsGuard` refuses a write to any `ReadOnly` provider before any IO.
