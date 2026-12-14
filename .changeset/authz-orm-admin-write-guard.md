---
"@spinajs/authz-orm": minor
---

`authz.verify.guardAdminWrites` (default `false`): admin batches that change the policy IR (ABAC `policy.put`, `policy.delete`, and `scope.forget` for the policies stored at the node) are judged against the app's `authz.assertions.js` before they are applied. A write that breaks an assertion is refused with `AZV001`, the assertion and a counterexample, and one after which an assertion names a holder the policy does not have with `AZV005`; one after which a decided assertion is not decided, or whose verdict ran out of time, is refused with `AZV090` or `AZV003` unless `authz.verify.onUndecided` is `'allow'`. What was violated or not decided before the write, and what the IR cannot show (RBAC rule writes, a policy's scope and expiry), come back as notes on the results. Needs the optional peer `@spinajs/authz-verify` when on.
