---
"@spinajs/authz": major
---

`DefaultConditionCompiler.fromContainer(container)` is removed: `await container.resolve(ConditionCompiler)` gives the compiler of that container, as before. The class gets its functions, scope resolvers and adapters injected.

The configuration schema alone fills `authz.combine.default.algorithm`. A root `authz.combine` without an algorithm gets `deny-overrides`, also from a `set()` at run time, which refused it before. A configuration source that loads before the package files is no longer overwritten, so the algorithm it names takes effect.
