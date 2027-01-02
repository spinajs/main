# @spinajs/tenancy

For editing this package. Behaviour and API: [docs/tenancy/README.md](../../docs/tenancy/README.md). Read
[Tenant scope](../../docs/tenancy/01-tenant-scope.md) before changing `scope.ts` and
[Files per tenant](../../docs/tenancy/09-files-per-tenant.md) before changing `fs.ts`. A mistake here shows one tenant
the data of another, or runs work in the wrong tenant, and no error says so.

## Test

From `packages/tenancy`, one file or one test; none needs a live service:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.

- `tenancyApp({...})` of `test/support/app.ts` boots an application with only a `tenancy` section. The fs tests write
  real files, links and junctions below the temporary folder of the operating system.
- `queue-subpath`, `scheduler.test.ts` and `workflow.test.ts` start a second process that loads the built `lib/` of this
  package: run `npm run compile` first.

## Invariants

- **No scope is not "all tenants".** `tenantScope()` is `undefined`, `requireTenant()` throws. A reader that treats
  `undefined` as "all" reads every tenant. `scope.test.ts`: "has no scope outside every run, and "none" is not "all"".
- **A change of scope also deletes `AuthzCache` from the store.** authz keeps decisions there with no tenant in the key.
  `authz-store.test.ts`: "gives every new scope its own authz request cache", "drops the authz request cache when …".
- **Guards run before anything is written**, and a refusal leaves the store as it was: "leaves the store untouched when
  a guard refuses the change". From one tenant to another there is only the way through `runAcrossTenants(reason)`.
- **`establishTenantScope` replaces any scope without that check.** It is for code that starts a unit of work which
  began elsewhere (queue, scheduler, workflow, CLI), and `index.ts` does not export it. No test holds the export.
- **The queue hook sets the scope of the message and never inherits**, because a consumer can run inside the context of
  its emitter: "carry: a message without a tenant runs with no scope, also inside the scope of whoever delivers it".
  It replaces the scope and keeps the other keys of the store, as the CLI hook does. Only schedule runs and workflow
  activations pass `inherit: false` and start with an empty store, with no principal or request id: "enters a tenant as
  no principal …", "runs an activation as no principal, whoever drives the engine".
- **`x-spinajs-tenant` is written only from the ambient scope.** `beforeEmit` drops what the caller put there, in any
  letter case: "drops a tenant header the caller wrote, and keeps the other headers".
- **An unknown or suspended tenant fails a job for good; a registry that does not answer means a retry.** Swapped, one
  loses jobs and the other retries without end: "refuses for good a message for a tenant that is not active …" and
  "refuses a message when the registry fails, logged apart from a refused state".
- **The order of the hooks is part of the contract.** The tenant hook (-100) runs outside the hook of `authz-queue`
  (-50), the initiator hook (-40) inside it; `TenantFsGuard` (-1000) runs before every other fs middleware: "wraps a hook
  of the default order registered before it …", "runs inside the hook of authz-queue (-50) …", "refuses an action with
  no tenant scope and across all tenants, before any other middleware".
- **The registry cache stores nothing that was read while `invalidate()` ran** (`generation`), and its time counts from
  the start of the lookup. Else a suspended tenant comes back: "keeps nothing a lookup found while invalidate(id) …".
- **A filter on the state is checked again.** A registry may ignore `list({ states })`, so `forEachTenant` and
  `activeTenants` look at `state` themselves: "visits only the requested states when the registry ignores the filter".
- **`Configuration.get` cannot wait, so a tenant's settings are loaded before they are read.** A read for a tenant that
  is not loaded throws; it never answers the shared value. `valuesOf` runs inside `get` and must not read the
  configuration. A change reloads settings, it does not forget them. All in `config-branch.test.ts`.
- **`admitTenant` remembers the settings before it asks the access check**, or a write during the check is overwritten
  with the old ones: "an admission whose access check ends after a write and its reload keeps the new settings".
- **`CLOSED_CONFIGURATION_ROOTS` are never overridable**, whatever an application lists: "refuses at boot an overridable
  path under a closed root, naming the entry". Add the root of a new package that holds access, storage or secrets.
- **A data part removes rows only of a `deleting` tenant, in its own scope** (`assertDeletingTenant`), may be called
  twice, and its `sweep` answers a count, or `undefined` when it cannot count: a wrong `0` ends the deletion early.
  Sessions (10) and tokens (15) come before all data. Held by the `*-part` tests and `lifecycle.test.ts`.
- **A part finds what it deletes when it runs**, not when it is built: the parts are listed without a database.
  `TenantFilesPart` starts `fsService` itself, or a tenant seems to have no files in the CLI.
- **`fsTenant` overrides every hook of `fsWrapper`.** One left out gives the backend a path without the tenant's prefix:
  "overrides every hook of fsWrapper …". `target()` normalizes a path before it puts the prefix in front.
- **Directories are compared by file identity, never by text**, in the boot rules and in the upload check; `ReadOnly`
  makes no disk call and answers `true` when it cannot tell. Held by `fs.test.ts` and
  `fs-upload-source.test.ts`, `ReadOnly` by `fs-behaviour.test.ts`.
- **The entry points `./queue`, `./scheduler`, `./workflow`, `./cli` import `./index.js`**, not single files: the index
  registers the registries, and a worker may load nothing else. Three second-process tests; none holds `./cli`.

## Where a change reaches further

- **The store key `Tenant` and the shape of `TenantScope`** are read by name, without a dependency, in `log`
  (`scalar-context.ts`), `audit` (`context.ts`), `authn-session` (`issuer.ts`) and `authn-token` (`service/tenant.ts`).
  The last three also copy `TENANT_ID_PATTERN`. No test here compares the copies.
- **A tenant id** is part of a cache key, an idempotency key, a file path, a branch name (`tenant:<id>`), a queue
  header, a session and a token. A wider pattern needs all of them; `*` must stay outside it, since it means "all".
- **`name` and `module` of a data part** are stored by `tenancy-orm`: the step `part:<name>` of a deletion, and the
  module on the tenant's row and in `tenancy_bridges`. After a renamed module every export and deletion refuses to run.
  The parts `teams` (100) and `authz` (200) of `tenancy-orm` run between the orders used here.
- **Scope guards** are used by `tenancy-orm` (no change inside a transaction) and `tenancy-tracing` (the span).
- **`TenantChangeBus`**: `tenancy-cache` replaces the bus; `tenancy-orm` closes connections on a change.
- **The JSDoc tag `@spinajs tenant-run`** on `runInTenant`, `runAcrossTenants` and `forEachTenant` is read by
  `@spinajs/compiler` (`docs/compiler/markers.md`). Without it the doctor no longer sees that a callback changes scope.
- **The `tenancy.http` keys** belong to `tenancy-http`, their schema and defaults are here.

## Old patterns

They break the rules of `using-di` and `shared-helpers`, or the rule "one class, one job". Do not copy or extend them:
the module-level set `guards` and `onTenantScopeChange`; `tenantRegistry()`, `tenantAccess()`, `admitTenant()`,
`loadTenantSettings()`, `checkTenantSettings()` and `tenantChanged()`, functions that take a container (in a class,
inject `TenancyServices`); `DI.resolve` inside the data parts, where `TenantWorkflowPart` shows `@LazyInject`;
`sessions.ts`, which resolves `DefaultSessionIssuer` and not a contract; `revokesTenant` in `tokens.ts`, which looks for
a method by name; the maps and `remember()` of `cache.ts` (use `LruTtlCache` of `@spinajs/util`); `fs.ts`, which holds
the provider, the boot rules, the guard, the export store and a data part in one file.
