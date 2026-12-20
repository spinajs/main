---
"@spinajs/authz-rebac": minor
"@spinajs/authz-abac": minor
---

`TupleHistoryContributor` and `PolicySplicer`, lane L's replay readers of `authz_rebac_tuple` and `authz_policy`, are removed. Tuples and stored policies replay from the history trail through `@spinajs/authz-replay/rebac` and `@spinajs/authz-replay/abac`.
