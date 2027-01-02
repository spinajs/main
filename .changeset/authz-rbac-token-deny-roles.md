---
"@spinajs/authz-rbac": patch
---

Assignments of deny roles also apply to requests that authenticate with a token (an API key, a personal access token), in checks and in lists. `authz.token.excludedRoles`, the roles of the token and the `TokenRolePolicy` narrow the other roles, as before. A token whose owner holds a deny role can lose access.
