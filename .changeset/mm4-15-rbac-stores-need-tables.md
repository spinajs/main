---
"@spinajs/authz-rbac": patch
---

From the 3.x merge-up (#926). Breaking: the boot is refused when a database store has no connection or table, naming the store and the migration.

`RbacModel.init` checks every database store it got (`DbAssignmentStore`, `DbMembershipStore`, `DbRuleStore`, `DbLinkStore`): a connection must answer to the `authz` alias and each RBAC table of the store must exist on it. Otherwise the domain's boot fails with one `AuthzConfigError` that names each store, its `authz.rbac.stores.*` key, what it misses, and the in-memory stores an app with roles in config only can name instead. Before, the boot passed and every check was denied with `model_error`.
