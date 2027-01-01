---
"@spinajs/authz": minor
"@spinajs/authz-orm": minor
"@spinajs/authz-rbac": patch
---

Row level security follows the delegation of an agent acting for a user (`onBehalfOf`), as checks do. Under `delegation: 'inherit'` the session sends the settings of the user, narrowed by the role ceilings of both and, for an agent token, by the token role rules; the agent needs no role of its own. Under `'intersect'`, the default, it sends the permits of the agent and the denies of both: the permits the user lacks are left to the application's check, and lists give such an agent no row.

The policies hold role ceilings only. The application's check enforces the permission, resource and expiry ceilings of the agent and of the user, so a policy may show more rows than the check allows. The session sends empty lists, which grant nothing, for a delegation the engine refuses, a chain deeper than `authz.engine.maxDelegation`, and any principal with a ceiling that covers nothing: expired, or with an empty `permissions` or `resources` list. `coversNothing(ceiling, now)` of `@spinajs/authz` is that test.

`RlsSubjectKeys.keys()`, `denyKeys()` and `roles()` get the agent as an optional third argument, `actor`, when the principal is the user of an `inherit` delegation.

Only the settings change, so this needs no new policies of its own. The denies of the user under `intersect` are read by policies generated since `spina.deny_subject_keys`: one run of `spinajs authz:rls` after all the row level security changes of this release is enough. Apply the new policies before the first process of this version serves requests.
