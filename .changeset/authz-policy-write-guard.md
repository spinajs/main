---
"@spinajs/authz": major
"@spinajs/authz-abac": minor
"@spinajs/authz-rbac": minor
"@spinajs/authz-http-admin": patch
---

Breaking: `AuthzAdminBackend` has a new abstract member, `readVersion(domain, tx?)`. A backend of your own must implement it; `MemoryAuthzAdminBackend` and `DbAuthzAdminBackend` do.

`PolicyWriteGuard`: a port `AuthzAdmin` asks, once per batch and after the permission checks, whether the policy the batch would leave is acceptable. A refusal (`PolicyWriteRefused`) fails the batch at the named command before anything is applied and can carry `detail` (`AuthzAdminError.detail`); what a guard did not check comes back as `notes` on ok results. A guard that judges a batch pins the domain version first (`pin()`, which also makes every model `refresh()`), and the batch then commits only if that version is unchanged inside its transaction, else it fails with `conflict`. Nothing registers a guard by default. `IRCompileContext.pending` lets a model compile its IR fragment as if admin commands had committed: ABAC applies pending `policy.put`, `policy.delete` and `scope.forget` (the stored policies at the forgotten node) and reports a change of a policy's scope or expiry as unchecked; `AbacModel.refresh()` re-reads the stores and refuses inside an ORM transaction. RBAC reports pending rule writes, and the rules a `scope.forget` deletes, as unchecked (`reportRuleWrites`). `DbAuthzAdminBackend.readVersion` reads inside the admin transaction it is given and refuses to read outside one while another transaction is open on the connection. The admin HTTP answer schema lists `detail`, `notes` and the guard's refusal codes.
