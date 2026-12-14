---
"@spinajs/authz-ir": minor
---

The reference evaluator reads what the engine reads about who asks: `PrincipalFacts.companions`, `EvalInput.actor` (and `CaveatInput.actor`, `CaveatContext.actor`), and a caveat's optional `principalTypes`, which hold where the principal's type or a companion's is listed. `actor.*` reads the actor, under `inherit` delegation the agent, and the principal when nobody acts apart from it. A conditional tuple's caveat reads the principal as the actor, as the ReBAC engine does, so a tuple context cannot supply `actor.*`. The OpenFGA export writes a caveat with `principalTypes` as a stand-in with a warning (refused under `--strict`), and `irToRebacConfig` leaves such a caveat out (the ReBAC engine reads only the expression), with the subject types that need it. The canonical form sorts `principalTypes`. No compiler emits `principalTypes` yet, so no policy hash changes.
