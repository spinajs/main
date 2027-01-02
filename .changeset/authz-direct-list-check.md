---
"@spinajs/authz": major
---

`ListSupportHook` and `checkListSupport()` are removed: `AuthzAdmin` runs the `ListSupportGuard`s itself on a `policy.put` or `rule.put`, after all `authz.admin.command` hooks. Register an own check as a `ListSupportGuard`. The answers stay, except that `execute()` now rejects with the error of a guard that cannot be built; before, the command failed with `hook_error`.

The `failed` part of an `authz.admin.command` hook now also sees a refusal of this check, `hooks.timeoutMs` no longer limits it, and an admin command goes through the hooks runner only when a registered hook matches.
