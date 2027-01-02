---
"@spinajs/authz-rbac": minor
---

`ConfigRoleStore` reads `authz.rbac.roles` and `authz.rbac.ladders` through `@Config` alone, and the configuration schema alone checks their shape, at boot and on every `Configuration.set`. A malformed role is refused with `InvalidConfiguration` as before. **Breaking** for code written against an earlier build of `@spinajs/authz-rbac`: the constructor takes no `Configuration` any more. Register the store in the container whose configuration it reads; in a test, use `bindConfiguration(new ConfigRoleStore(), container)` of `@spinajs/authz-testing`. The in-memory configuration of that test kit does not check roles; a test that needs the check uses `bootConfiguration`.
