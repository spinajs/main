---
"@spinajs/authz-ir": minor
"@spinajs/authz-rbac": patch
"@spinajs/authz-abac": minor
"@spinajs/authz-replay": patch
---

RBAC and ABAC bind a permission on every resource type of its definition instead of the first one (`PermissionBinding.also`), so a file permission (`fs:*`, types `fs`, `dir`, `file`) is checked, replayed and verified on files and directories. `AbacPolicyTerms` gains `permitAt` and `denyAt`, the terms per type. `StoredPlaceholder.type` names the type a stored-policy placeholder sits on; the RBAC and ABAC splicers, and the ABAC row splicer of `@spinajs/authz-replay`, read it. The policy IR and `policyHash` of affected RBAC/ABAC policies change; the next boot records a new policy version.
