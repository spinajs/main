---
"@spinajs/authz-rbac": minor
---

`rbacToIR` admits the wildcard subject `<type>:*` on every role relation, next to `<type>` for each principal type (`allowed: ['user', 'user:*']`). The engine honours an assignment to `{ type: 'user', id: '*' }` for every user; the IR dropped it, so the reference evaluator denied what the engine allowed (and allowed what a wildcard deny role denied), `authz:verify` answered `never(public, …)` with a false `holds`, and a replay of such a decision was divergent. The compiled IR of every RBAC policy, and with it the `policyHash`, changes again (as with the other RBAC IR changes of 4.0), and the OpenFGA export writes `[user, user:*]` on role relations.
