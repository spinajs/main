---
"@spinajs/authz-orm": minor
"@spinajs/authz-rbac": patch
---

Row level security follows the delegation of an agent acting for a user (`onBehalfOf`), as checks do. Under `delegation: 'inherit'` the session sends the settings of the user, narrowed by the role ceilings of both and, for an agent token, by the token role rules; the agent needs no role of its own. Under `'intersect'`, the default, it sends the permits of the agent and the denies of both: a permit the user lacks is refused by the check of the application, not by the policy. A delegation the engine refuses, or a chain deeper than `authz.engine.maxDelegation`, reaches no row.

`RlsSubjectKeys.keys()`, `denyKeys()` and `roles()` get the agent as an optional third argument, `actor`, when the principal is the user of an `inherit` delegation.

Only the settings change, so this needs no new policies of its own. The denies of the user under `intersect` are read by policies generated since `spina.deny_subject_keys`: one run of `spinajs authz:rls` after all the row level security changes of this release is enough.
