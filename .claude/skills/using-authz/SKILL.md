---
name: using-authz
description: Use when a package declares or checks a permission, protects a row, list, file or job, runs code as another principal, changes or reads roles, policies or sharing, ships its own authorization model, or tests any of these.
---

# Check a permission, protect data, change rights

For editing the packages themselves, read the `CLAUDE.md` of the `authz*` package instead. Look first at the
`authz.permissions` and `authz.rbac` keys in `src/config/` of your package: the permission may exist. Most mistakes here
raise no error: they show a row or run an action that nobody allowed.

| Need | Mechanism | Page in `docs/` |
| --- | --- | --- |
| A new permission | `authz.permissions` in the package's config; `list: true` when a list uses it | `authz/02-permissions.md` |
| Protect a route | `@Access('invoice:update', { resource: fromParam('id', 'invoice') })` or `fromModel(Model, 'id')` | `authz-http/01-protecting-routes.md` |
| Check in a service | Inject `AuthzDomains`, `await this.Domains.service('root')`, then `assert`, `can`, `checkMany` for one resource, `checkAll` for many | `authz/03-checking-permissions.md` |
| List, count or bulk write of allowed rows | `Model.query().accessible('invoice:read')` | `authz-orm/01-access-lists.md` |
| A model whose rows need permission | `@AccessResource(type)`, `@Parent(type)`, `@Owner()`; `registerAccessResource()` for a class you do not own | `authz-orm/04-access-resources.md` |
| Work without a user | `runAs(SYSTEM, 'why', fn)` of the service | `authz/recipes/03-run-code-without-a-user.md` |
| A background job | `@Job({ runAs: 'initiator', access })`, with `access: 'none'` and a `reason` when it needs no permission; or `runAs: 'system'` with `access` or `@SystemTask(reason)` | `authz-queue/01-job-authorization.md` |
| Files | `authz.fs.<name>` with `mode: 'enforce'`; `FsAcl` to share; `fromFsPath` for a route | `authz-fs/README.md` |
| Change roles, rules, policies or shares | `admin().executeOrThrow(actor, commands, { reason })`; `execute()` returns the failures instead | `authz/10-authz-admin.md` |
| Rights over HTTP for an admin screen | Install `@spinajs/authz-http-admin` | `authz-http-admin/README.md` |
| Who holds a role, as a subquery | `assignmentHoldersQuery()` of `@spinajs/authz-rbac` | `authz-rbac/02-database-storage.md` |
| A model of your own | `AuthorizationModel` with `toIR()`, proved by `runModelConformance` | `authz/08-writing-a-model.md` |
| Decisions kept in the cache of the application | Skill `using-cache` | `authz-cache/README.md` |

Which model grants it: a role held somewhere is RBAC, a rule on attributes or a deny over everything is ABAC, and
sharing one object through people, groups or a parent is ReBAC. An owner that is a column needs no tuple: `@Owner()`
and a role grant with `relation: 'owner'`.

## Rules

- In a class, inject `AuthzDomains`. The shortcut `authz()` is for code outside DI, such as a model method. It throws
  until the root domain has booted, so never call it at import.
- An allow can be conditional: for a bare ref `can()` and `assert()` pass when only some rows may pass. Give them the
  loaded row, or require `definite(decision)`.
- Models do not authorize writes: `update()` and `destroy()` run for everybody. Load the row, `assert()`, then write.
  Check a create on the parent ref, and a move on the row and on the new parent.
- Check before you write, not after a write in the same transaction: a rollback does not take the kept answer back.
- `@Access` without `resource` checks the type only. Apply the rest with `.accessible()` in the action. A further
  condition goes in `also`: a second `@Policy` is an alternative.
- `fields: 'filter'` needs a plain object or list as the reply. For a page `{ items, total }` leave it out, and filter
  `items` in the action with `decisionFields()` and `redact()`.
- `SYSTEM` skips the admin guard. Give `AuthzAdmin` the user who asked, or an escalation goes through.
- An `idempotencyKey` names one click of the user and one call, not the values: the same change can be right twice.
- Write `@AccessResource` rows through the model. Raw SQL leaves the ancestor table wrong until
  `authz:ancestors-rebuild <type>`, and keeps the grants held at a deleted row. Give such rows text or integer keys:
  a role or a deny held at a parent does not reach a row with a `@Uuid()` key.
- Filter a list with `.accessible()`, never in code after the read: page and total would be wrong. A `list: true`
  permission takes only grants and policies that a query can express. The `authz.check` hook does not see lists,
  `checkMany()` or `checkAll()`.
- Pass on the principal you were given (`@CurrentPrincipal()`, `current()` of the service). Without one the caller is
  `UNATTENDED` and everything is denied, also in a job without `runAs`. `SYSTEM` is only for the app's own work.
- Check a permission, not a role name. Write roles, rules and tuples through `AuthzAdmin`, not a store or a table: it
  runs the guard and drops cached decisions.
- An app chooses the models: a package ships permissions and roles, not `authz.models`. A base package imports
  principal types from `@spinajs/principal`, and metadata from `@spinajs/authz-orm/entries`.

Test your code with `testHost` and `StaticModel`, your roles and policies with the real model, and add one refusal to every
allow test: `docs/authz-testing/01-permission-checks-in-app-tests.md`.
