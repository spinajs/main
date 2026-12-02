---
'@spinajs/fs': minor
---

`fsWrapper`: the base class of a provider that keeps its files on another provider, named by the `provider` option. `fsTemp` extends it; `fsTemp.signedUrl()` now asks its backend instead of throwing `MethodNotImplemented` itself. `fs.ReadOnly` and `fs.ScopedPaths` (both `false` by default) tell a guard or a store what a provider is.
