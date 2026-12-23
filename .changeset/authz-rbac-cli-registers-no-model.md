---
"@spinajs/authz-rbac": patch
---

Importing the `authz:*` command files of `@spinajs/authz-rbac` no longer registers its record models (`AssignmentRecord`, `MembershipRecord`, `RuleRecord` and four more). The CLI imports every command file on every `spinajs` run while the migrations of those tables come only with the package index, so a strict table check in a CLI process failed on `authz_assignment` and the other RBAC tables. A command now loads the RBAC admin handlers and stores when it runs, before it boots anything. When a CLI hook resolved the Orm before that (`--tenant` with the tenancy-orm registry), the command refuses with an `AuthzConfigError` naming the records; list `@spinajs/authz-rbac` in `system.cli.imports` for such runs.
