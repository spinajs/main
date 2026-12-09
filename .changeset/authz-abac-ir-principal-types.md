---
"@spinajs/authz-abac": minor
"@spinajs/authz-verify": minor
---

`abacToIR` compiles a policy's `principalTypes` to the caveat's `principalTypes` list, which the reference evaluator matches against the principal and its companions as the engine does, instead of a `principal.type in [...]` condition that missed companions. `actorTypes` stay `actor.type in [...]`. The compiled IR and the policy hash of every ABAC policy with `principalTypes` change once; this lands with the RBAC IR changes of z-25, z-26, z-27, the role prefix (z-29) and the companion marks (z-34), released together, so a stored policy version changes once per upgrade. Recompile a committed `authz.ir.json` (`spinajs authz:compile`). `@spinajs/authz-verify` reads `principal.type` as the principal's own type and decides ABAC policies with `principalTypes`, `actorTypes` and `principal.type` conditions; `principal.type` compared with a reference stays undecided.
