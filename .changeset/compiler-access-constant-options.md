---
"@spinajs/compiler": patch
---

`@Access(permission, OPTIONS)` with the options in a `const` or behind a spread records its `resource` and `also` in the manifest, as if they were written inline. `also` of `@SocketAccess` is read the same way. Before, the `also` policies were missing from the manifest and `AUTHZ007` did not check the resource.
