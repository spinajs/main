---
"@spinajs/authz-rbac": major
---

`rbacToIR` marks every role relation `companionsHold`: the policy IR now reads a companion's assignments (the signed-in user behind a share link) for the principal, as the RBAC engine does. Before, the reference evaluator, `authz:verify` and decision replay read them for the principal alone, so a companion's role was missing and a companion's deny role was ignored. The new key `authz.rbac.principalTypes` (default `['user']`) lists the subject types the IR admits on role relations; list every type your principals and their companions have. The policy hash of every policy with RBAC roles changes (one of the moves released together with z-25, z-26, z-27, z-29 and z-33); recompile `authz.ir.json`.
