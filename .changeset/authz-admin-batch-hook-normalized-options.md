---
"@spinajs/authz": patch
---

The `authz.admin.batch` hook now gets the options as `AuthzAdmin` read them, not the caller's object. `opts` is always present, with `dryRun` and `consistency` filled in (`false` by default), and frozen; its type in `HookActions` is `opts: AuthzAdminOptions & { readonly dryRun: boolean; readonly consistency: boolean }` instead of `opts?: AuthzAdminOptions`. Before, a hook read the caller's object again, so an object whose `dryRun` getter answered differently to each reader could make a hook judge a dry run while the batch ran for real.
