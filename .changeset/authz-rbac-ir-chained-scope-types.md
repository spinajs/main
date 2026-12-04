---
"@spinajs/authz-rbac": patch
---

The policy IR reads a role at every one of its scope types. For a role that lists scope types without `$global`, `rbacToIR` let the walk up from a resource end at the first scope type it met, so the role held at a scope type further up (`scopeTypes: ['org', 'project']`, held at the org) or at a parent node of the same type was not read. Plain grants were not affected. A deny role held there was not subtracted, so the reference evaluator, the verifier and a replay answered `allow` where the engine denies; a grant restricted by a relation was missed, so they answered `deny` where the engine allows. Every scope type below `$global` now carries the role "held here or above". The compiled IR of an app with scoped roles changes, and with it its `policyHash`. `subjectSet` roles are compiled as before.
