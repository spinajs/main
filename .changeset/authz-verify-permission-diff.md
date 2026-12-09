---
"@spinajs/authz-verify": minor
---

`permissionDiff(base, head)` lists the holder x permission cells whose rating (`never`, `conditional`, `always`) changed between two policies. A widening carries a counterexample the reference evaluator allows on the head policy and not on the base one (`AZV010`), or says why there is none: `AZV090` without `z3-solver`, `AZV002` no scenario (exact engine), `AZV007` no scenario up to the bound (bounded engine, not a proof), `AZV003` undecided or allowed by the base too. Each row also names the engine and bound that answered. A permission that newly reaches an opaque part of the policy (an RBAC rule, a model without `toIR`, an undefined name) is a row of holder `opaque` (`AZV003`), although no cell changes. When the policies differ, the result carries a note: that no cell changed, instead of an empty table, or that the rows are not the whole change. `describeWidening(row)` renders one row. `VerifyCode` gains `AZV010`.
