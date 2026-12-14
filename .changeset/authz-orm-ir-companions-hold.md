---
"@spinajs/authz-orm": major
---

`ormToIR` marks the `owner`, `self` and `@Relation` column relations `companionsHold`, because a check, a list and row level security match those columns against the principal's companions too. The reference evaluator, `authz:verify` and decision replay now read a row owned by a companion as the engine does. The policy hash of every policy with these relations changes; recompile `authz.ir.json`.
