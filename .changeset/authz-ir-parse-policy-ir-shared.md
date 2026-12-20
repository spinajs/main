---
"@spinajs/authz-ir": minor
"@spinajs/manifest": minor
"@spinajs/cli": patch
"@spinajs/authz-orm": patch
"@spinajs/compliance": patch
---

`parsePolicyIR(text)` of `@spinajs/authz-ir` reads a policy IR file: the parsed JSON when its top level is that of `PolicyIR`, undefined otherwise. `isOpenAccess(groups)` of `@spinajs/manifest` says whether entry access lets everyone in. `spinajs build`, `authz:compile --check`, the compliance access matrix and the authz section of `manifest:diff` use them instead of private copies. `authz:compile --check` now reports a file with a stray top-level key as `invalid IR: not a policy IR`, and the compliance access matrix refuses one. The compliance entry-points section ignores an empty access group, as the route builder and `manifest:diff` do.
