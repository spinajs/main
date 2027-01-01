---
"@spinajs/authn-testing": major
---

`kitHooks(hooks)` resolves the runner in a container of its own instead of filling the fields DI injects. Its second argument and the type `KitHooksOptions` are removed: a runner with another `hooks.timeoutMs` or `hooks.maxDepth` comes from a container with that configuration, and a test that reads the runner's warnings attaches a log target to the logger `hooks`.
