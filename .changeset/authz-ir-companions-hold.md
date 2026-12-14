---
"@spinajs/authz-ir": minor
---

`RelationDef.companionsHold`: the reference evaluator matches a stored tuple of a marked relation against the principal and its companions, `listObjects` starts from the companions too, and the OpenFGA export keeps the mark. Under `principal.companions: 'refuse'` the evaluator denies a principal whose `onBehalfOf` chain carries companions, as the engine's gate does. Replay no longer refuses a record with companions under a policy that marks relations; under one that marks none it still does. `irToRebacConfig` lists a `companionsHold` relation in `problems` and leaves out a permission that subtracts it. No fragment emits the mark yet, so no policy hash changes.
