---
"@spinajs/authz-rbac": patch
"@spinajs/authz-ir": patch
---

The policy IR reads a role without `scopeTypes` wherever it is held. `rbacToIR` stored such a role on `$global` only, so an assignment of it at a node (`viewer` at `org:7`) was invisible to the reference evaluator, the verifier and a replay. They were wrong in both directions: for a permit role they answered `deny` where the engine allows, and for a deny role held at a node they answered `allow` where the engine denies. The role is now a stored relation on every type, held "here or above", and `mergeFragments` puts a default relation and a default permission of one name on a type together and lists the role there for ceilings. The compiled IR of an app with such roles changes, and with it its `policyHash`. A `subjectSet` role without `scopeTypes` is listed in `ir.opaque`, so the verifier reports `AZV003` for the policy; its sets living at a node are still not read, and the reference evaluator still answers `deny` for their members, not `unknown`.
