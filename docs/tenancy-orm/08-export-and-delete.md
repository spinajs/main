# Export and deletion of a tenant

## Export

```ts
// once, at startup: FsTenantExportStore writes exports to a file provider, and the part `files` adds the tenant's files
import '@spinajs/tenancy/fs';

const report = await lifecycle.export('acme', { fs: 'exports', path: 'acme-2026-11-30' });
```

An active or suspended tenant is exported into `<path>/` of the file provider `fs`:

| File | Content |
|---|---|
| `models/<ModelClass>.jsonl` | one line per row of the tenant, soft-deleted and archived rows included, `JSON.stringify(row.dehydrate())`, in primary-key order |
| what a data part writes | each data part registered by a bridge writes its own files (its bridge's page says which) |
| `manifest.json` | written last: `format`, `at`, the tenant record (settings included), `models` with their row counts, `parts` |

A folder without `manifest.json` is an export that did not finish; `export()` refuses it like a finished one: remove
it or export to another path. An export never overwrites a folder that holds one. Give each export its own path, never one shared between tenants: the store has no exclusive claim on a folder, so two exports to one path at the same time are not detected. The export runs inside the tenant's scope, so a tenant file provider (an `fsTenant` entry of `fs.providers`) keeps
it under the tenant's prefix. Suspend the tenant first for a consistent copy; rows written during the export of an
active tenant may or may not be in it.

`export()` refuses:

- a target whose `fs` is empty, or whose `path` is absolute, holds `\`, `.`, `..` or an empty segment (one spelling
  per folder);
- a tenant that is not `active` or `suspended`, also when a deletion claimed it between the first read and the lease;
- an application that registered no `TenantExportStore` (import `@spinajs/tenancy/fs`, or register a store of your own).

The models are the tenant models of the running application, read from the ORM's model descriptors; a shared model
that points at a tenant model is not exported. `tenantDataPlan(orm)` answers that list, the order a deletion removes
the row-mode models in, and the shared models that point at a tenant model.

## Deletion

```ts
await lifecycle.suspend('acme', 'contract ended');
await lifecycle.delete('acme', { reason: 'contract ended, ticket 4711', keepExport: true });
```

A deletion cannot be undone. It needs a reason and a suspended tenant (an active one is refused; a `provisioning`
one whose provisioning failed for good may be deleted too). If a resume or a move to `active` commits after the
deletion read the tenant under its lease, the deletion's first record write, which also needs the state it read,
changes nothing: the deletion fails with "is active; suspend it first", the tenant stays `active`, and no started
deletion is left on it. A move to another state by hand in that window fails the deletion with a `ConcurrencyConflict`
that names the move; run the deletion again. It runs these steps, each written down and skipped when the deletion runs again:

| Step | What is removed |
|---|---|
| `deleting` | nothing: the state moves to `deleting`, and the process that runs the deletion closes its connections of the tenant |
| `part:<name>` | what each registered data part keeps of the tenant, in the parts' `order` (see "What a deletion leaves") |
| `schema` | on every connection with schema-mode models, only for a schema that carries this row's mark and whose drop takes nothing outside it, in one transaction: `DROP SCHEMA "<schema>" CASCADE`, then a tombstone of that name (marked `spinajs:tenant-deleted:...`) whose tables and views refuse every statement, so a connection another process still holds fails instead of reaching a shared table. A schema marked for another row, one whose drop would take an object outside it, and one whose tables a unit of work still holds stop the deletion here (see "A deletion that stops") |
| `rows:<Model>` | the tenant's rows of each row-mode tenant model, soft-deleted ones included, a model before every model it references |
| `drain` | nothing: the deletion goes on only once `tenancy.lifecycle.drainMs` (15 minutes) has passed since the suspension, so that the work admitted before it has ended if it runs shorter than that; before that it stops, and a later call goes on (see "A deletion that stops"; what the drain covers is written below the table of stops) |
| `rows:verify` | every part once more, while a row written after its part ran is still there to read; then the same deletes once more, then a count: rows written meanwhile by something admitted before the suspension go too; rows that keep coming stop the deletion here |
| `parts:verify` | every part and the rows' deletes once more, as in `rows:verify`, then every part again until a pass removes nothing: what a unit of work wrote into a part's store after its part ran goes too; a store that keeps receiving rows stops the deletion here |
| `deleted` | the row's domains and settings; the state moves to `deleted`. The row, its id, slug and name stay, so the id is never reused; so does the tombstone's schema name |

A data part runs only in a process that registered it; its package's page names the import that does. Every
lifecycle operation writes the modules of its process's data parts and event sink onto the tenant's row, so a process
that misses one refuses to export or delete that tenant before anything is removed, and names the import:

```text
tenancy-orm: tenant "acme" was served with @spinajs/tenancy-orm/teams, which this process did not import, so its delete would leave their data out
```

The bridges a deletion needs are those on the tenant's row and every bridge any process of the installation was
served with: each process writes the bridges it has into the table `tenancy_bridges` when its ORM starts and whenever a
bridge registers later; a write that failed (the table not migrated yet) is tried again at the next bridge that
registers, the next tenant the process serves and each export and deletion. An export or a deletion that cannot write
and read the table refuses and names it. A tenant created in a process that had no bridge has none on its row, and its
deletion still needs every bridge the installation has recorded.

`Tenants_2026_12_01_00_00_00` and `TenancyBridges_2026_12_03_00_00_00` run with `migrate-up`; start the application
once after it, so that it records its lifecycle bridges, before an operator deletes a tenant from a CLI.

If the application no longer has a bridge it once had, name it:

```ts
await lifecycle.delete('acme', { reason: 'contract ended', leaveBridges: ['@spinajs/tenancy-orm/teams'] });
```

From the CLI: `spinajs tenant:delete acme --reason "contract ended" --confirm acme --leave-bridge @spinajs/tenancy-orm/teams`.
The data of a left bridge stays where it is, and the `attempt` event lists the left modules (`data.left`).

**A limit: leaving a bridge rests on your word.** The deletion accepts a left module only when the tenant or the
installation was served with it and the running process did not import it; it cannot tell whether the application
still uses that module, because the process that lacks the bridge is the one asking. Before you leave one, check which
modules the installation recorded, and that the application's sources no longer import it:

```sql
SELECT module, first_seen FROM tenancy_bridges ORDER BY module;
```

What the left bridge's part would have removed of the tenant stays. The table keeps the module, so every later
deletion needs the same `leaveBridges`.

The `spinajs` CLI loads its command files, not the application's imports: import the bridges in a file of the
application's own `system.dirs.cli` (see [Bridges in the CLI](09-admin-cli.md#bridges-in-the-cli)). A tenant whose deletion failed stays `deleting`, which refuses every request, job
and command; calling `delete()` again continues with the step that failed.

Before anything is removed, the event `tenant.delete` with outcome `attempt` goes to the registered
`TenantLifecycleEvents`; a sink that refuses it stops the deletion. The event carries the notes of the walker: a
shared model that points at a tenant model keeps its rows. When the database enforces such a reference, the `rows:`
step of the tenant model fails until the application removed them. `provision()`, `suspend()`, `resume()` and
`export()` report an `ok` event too.

Tenant models that reference each other in a circle cannot be ordered: such a deletion is refused before it starts.

## A deletion that stops

A deletion never reports `deleted` with something of the tenant left that it can see, and never drops what is not
the tenant's. When it cannot go on it throws `TenantDeletionStopped` (`step`, `objects`), records the `failed` event
with `data.stopped`, and leaves the tenant `deleting`: refused everywhere, and continued by the next call of
`delete()` from the step that stopped.

```text
tenancy-orm: the deletion of tenant "acme" stopped at step schema: objects outside its schema depend on it, and dropping the schema would drop them too: lcp: rule _RETURN on view acme_report
```

| Step | Why it stops | What to do |
|---|---|---|
| `schema` | dropping the tenant's schema would drop or change an object outside it, of any kind (a shared view, a foreign key into it, a shared column or index that uses one of its types, collations, functions, operators or text search configurations, a default, trigger or policy using one of its functions or tables, an extension installed into it, a table of it that is a partition of a shared table); the message lists them (see "Dropping a tenant's schema" in [the lifecycle](07-lifecycle.md)) | remove them, or change them so they no longer use the schema, and run the deletion again |
| `schema` | a unit of work still holds a table of the schema (a request or job admitted before the suspension, a session idle in a transaction), so the drop did not get its lock within 30 seconds; nothing was dropped | let that work end and run the deletion again; the message ends with the driver's hint on where the database shows that work (PostgreSQL: `pg_stat_activity`) |
| `schema` | the schema carries the mark of another row: another installation on the same database, another tenant, or this tenant's row rewritten without its token | if the data is this tenant's, run the statement the message prints, which the driver writes to mark the schema; if it is someone else's, this row names the wrong schema: `UPDATE tenants SET placement = NULL WHERE id = '<id>'`; then run the deletion again |
| `schema` | the schema carries no tenant mark (created by hand or before the lifecycle); nothing was dropped; `objects` names the connections, the message the tables each holds | if it is this tenant's, run the statement the message prints, which the driver writes to mark the schema, then run the deletion again |
| `drain` | the tenant was suspended less than `tenancy.lifecycle.drainMs` ago; its data is removed already. Nothing waits and nothing runs the rest for you: the call ends with the stop, and the tenant stays `deleting`, refused everywhere, until the deletion runs again | run the same deletion again after the time the message names: `delete(id, { reason })`, or `spinajs tenant:delete <id> --reason <reason> --confirm <id>` ([Tenant commands](09-admin-cli.md)); started and left alone, the tenant stays `deleting` for good |
| `rows:verify`, `parts:verify` | something keeps writing for the tenant | find what still runs for it (a long job, a socket, code that enters the tenant without admitting it) and run the deletion again when it ended |

Set `tenancy.lifecycle.drainMs` to the longest time a request, job or command of the application runs:

```json
{ "tenancy": { "lifecycle": { "drainMs": 900000 } } }
```

What the suspension stops, and what the drain is for: from the suspension on, every entry point that admits the
tenant first refuses its new work: an HTTP request, a socket handshake, a queued job (`@spinajs/tenancy/queue`), and
every other entry built on `admitTenant()`; at once in a process that listens on the tenant change bus, otherwise once
`tenancy.registryCacheMs` passed. What was admitted before keeps running; the final pass runs only once `drainMs`
has passed since the suspension, and does not see whether that work ended. Code that enters
a tenant with `runInTenant()` without admitting it (an application's own loop over a list of tenants it keeps) is not
stopped by anything: check the tenant's state there.

What the drain covers: work admitted before the suspension that ends within `drainMs`, less `tenancy.registryCacheMs`
in a process without the tenant change bus (the suspension reaches its gate only after that time). The final pass then
removes what that work wrote.

What it does not cover: work that runs longer. A queued job has no time limit, and a scheduled run keeps its lease
while it runs (it ends at its schedule's `timeout`, if one is set). An open socket of the tenant is checked at its
handshake only, so it keeps working until it closes; one with a session closes at its next revalidation
(`http.socket.auth.revalidateMs`, never when it is `0`). If such work is still running when the final pass runs, the
pass removes what it wrote until then. The deletion stops (`rows:verify` or `parts:verify`, the tenant stays
`deleting`) only when rows appear again while the pass itself runs; otherwise it reports `deleted` while that work
still runs, and what it writes afterwards stays, unnoticed: a call of `delete()` on a deleted tenant returns at once
without looking. No request, job or command of a deleted tenant is admitted to act on them, and a schema-mode table
refuses the write, but rows in row-mode tables and in the parts' stores stay. So before deleting a tenant whose work
can run long, stop the workers that run its jobs and cancel its running scheduled runs, or set `drainMs` above the
longest of them.

`drainMs: 0` turns the wait off: the final pass then proves only that nothing wrote until it ran. It is meant for
tests; a production process with `0` logs a warning when it starts.

## What a deletion leaves

A deletion is not an erasure. It removes the tenant's data and the rows that would act for the tenant; it keeps the
trails that record what happened:

| Kept | Why, and until when |
|---|---|
| `orm_history` | the before and after images of the tenant's rows stay readable, field by field, until the history's retention removes them |
| the audit trail | its hash chain cannot lose rows; the `tenant.delete` events are in it once a sink writes them there |
| the authz change log | what was granted and revoked, and by whom |
| cache entries tagged with the tenant | they live to their TTL; no request of the tenant reaches them, since a deleted tenant is never admitted |
| jobs already in a broker | they cannot be taken back; when one arrives, `@spinajs/tenancy/queue` refuses it (`TenantQueueHook` admits the tenant first, and a deleted tenant is not admitted: `PermanentJobFailure` `tenant_unavailable`). A job emitted with `tenancy: 'none'` or without the tenant header is not a tenant's job and runs |

What acts for the tenant goes, each through the data part of the package that keeps it. These parts delete; they
write nothing into an export.

- `@spinajs/tenancy/sessions` (part `sessions`, order 10, first; `@spinajs/authn` and a session issuer such as
  `@spinajs/authn-session` installed): with it imported, deleting a tenant ends every session bound to it through
  `revokeTenant` of the registered `SessionIssuer`. The next request of one is refused on every process, an open
  socket of one closes at its next revalidation (`http.socket.auth.revalidateMs`; never when it is `0`). A socket
  opened without a session, a session issued outside any tenant and one issued across all tenants are not ended by
  this part. When the session store fails, the deletion stops at this part. A session issuer that binds no session to
  a tenant rejects `revokeTenant`, which stops it here too.
- `@spinajs/tenancy/tokens` (part `tokens`, order 15; `@spinajs/authn` and a token service such as
  `@spinajs/authn-token` installed): with it imported, deleting a tenant revokes every live API token bound to it
  through `revokeTenant` of the registered `TokenService` (`DbTokenService` has it). The rows stay, revoked; the next
  request with one is refused, at once in this process and, in another, once its validation cache drops the token
  (`authn.token.cache.ttlSeconds`, sooner with `@spinajs/authn-cache`). A token created outside any tenant and one
  bound across all tenants are not revoked by this part. Each pass is audited as `token.revoke` with
  `{ tenant, count }` and the actor `system:tenancy`. A token service without `revokeTenant` stops the deletion at
  this part (`NotSupported`).
- `@spinajs/tenancy/idempotency` (part `idempotency`, order 910): the idempotency records claimed in the tenant, stored replies included. A record claimed before the migration `Idempotency_2026_12_02_00_00_00` names no tenant and stays until its TTL, as does the reply of a socket command.
- `@spinajs/tenancy/queue` (part `outbox`, order 900): every outbox row of a message emitted inside the tenant; an unsent one is dropped, never sent. A row written later for a deleting or deleted tenant is not sent either: the outbox relay asks `TenantQueueHook` before it publishes a row, and drops it. This holds in every process that runs the outbox relay (`queue.outbox.relay`) and imports `@spinajs/tenancy/queue`; a relay process without it sends the row. A relay process that the tenant change bus does not reach may still send such a row for up to `tenancy.registryCacheMs` after the state changed; its consumer refuses it.
- `@spinajs/tenancy/workflow` (part `workflow`, order 30): the tenant's workflow instances, with their steps and events.
- `@spinajs/tenancy/scheduler` (part `scheduler`, order 20): the tenant's schedule instances and runs, with their attempts, steps and log.

<!-- one line per control-plane part; the branches v4-tl-05a to v4-tl-05e each add theirs -->

The tenant is `deleting` from the first step: no request, job or command of it is admitted, at once in a process that
listens on the tenant change bus, otherwise once `tenancy.registryCacheMs` passed. The process that runs the deletion
closes its own connections of the tenant; a connection another process still holds fails on the tombstone after the
schema step.
A unit of work admitted before the suspension may still be running: a statement it sends on a placed table after the
schema step fails on the tombstone, and what it writes to row-mode tables and to the parts' stores is removed by the final pass (`rows:verify`,
`parts:verify`), which runs after the drain.

## The bridges

```ts
import '@spinajs/tenancy-orm/teams';   // part 'teams', order 100: purgeTenantTeams() inside the tenant
import '@spinajs/tenancy-orm/authz';   // part 'authz', order 200: scope.forget of tenant:<id> and of every resource of the tenant; export and deletion run as SYSTEM
import '@spinajs/tenancy-orm/audit';   // every lifecycle event goes to the audit trail, confirmed
```

Without `@spinajs/tenancy-orm/authz`, an export and a deletion run as the principal that called them; with authz
installed but the bridge not imported, a row-level filter of authz could leave rows out of an export, so import it.
`@spinajs/tenancy-orm/teams` imports the authz bridge too.

The `authz` part runs before the `rows:` steps, while the rows still name their keys: for every row-mode tenant model
that is an `@AccessResource`, it reads the tenant's rows (soft-deleted ones too) as SYSTEM and sends `scope.forget` for
each one, in batches of `authz.admin.maxBatch`, then for `tenant:<id>`.
A row written after the part ran (by work admitted before the suspension) that is still there at the final pass is
read the same way: `rows:verify` and `parts:verify` run every part again before they delete the rows, so the key of
such a row inherits no grant when another tenant's row takes it later. A row written after the part ran and deleted
by its model's `rows:` step (before the drain), and a row written between the final pass's run of the parts and its
delete, are left to authz-orm's delete observer: in the delete's own transaction with `DbAuthzAdminBackend`, after
the commit and best effort with another backend.

So a process that deletes tenants needs `authz.admin.backend: 'DbAuthzAdminBackend'`. With any other backend (the
default `MemoryAuthzAdminBackend` included) the deletion still runs, and the authz boot logs one warning
(`tenancy-orm`, `authz.admin.backend is not DbAuthzAdminBackend: …`): a forget after the commit that fails is only
logged, and another tenant's row that later takes such a row's key inherits its grants.

The commands run as SYSTEM through `AuthzAdmin`, which checks a permission at each node. At `tenant:<id>` the package's
configuration maps `scope.forget` to `tenant:forget`, a permission no role grants. At a row the command needs
`authz:scope.forget`, which the core does not declare: declare it for the `@AccessResource` types of your row-mode
tenant models, or the deletion stops at `part:authz`:

```ts
export default {
  authz: {
    permissions: { 'authz:scope.forget': { types: ['contract'] } },
  },
};
```

The `teams` part purges every team of the tenant with its sub-teams, groups, invitations and their authz scopes; a
team it could not purge stops the deletion at `part:teams`. Both parts refuse a tenant that is not `deleting`, or a
call outside that tenant's scope.

With `@spinajs/tenancy-orm/audit` (`@spinajs/audit` installed), every lifecycle event is written to the default trail
as an action on `tenant:<id>`, confirmed: a trail that cannot take the `attempt` event stops the operation before it
changed anything.

## Services and extension points

| Service | Token | Default | How to replace or extend |
| --- | --- | --- | --- |
| Export store | `TenantExportStore` (`@spinajs/tenancy`) | none: `export()` refuses without one; importing `@spinajs/tenancy/fs` registers `FsTenantExportStore` ([Files per tenant](../tenancy/09-files-per-tenant.md#exports-and-deletion)) | Register a class with `open(target)` that answers a `TenantExportWriter` and refuses a target that holds anything. |
| Data parts | `TenantDataPart` (`@spinajs/tenancy`), every registered one, by `order` | none | Register a subclass: `export()` writes what the part keeps of the tenant and answers how many items; `purge()` and `sweep()` serve the deletion. |
| System scope | `TenantSystemScope` (`@spinajs/tenancy-orm`) | `AmbientTenantSystemScope`: runs the export and the deletion steps as they are; `AuthzTenantSystemScope` (`@spinajs/tenancy-orm/authz`) runs them as SYSTEM | Register a subclass whose `run(fn)` gives them the rights of a system task. |
| Lifecycle events | `TenantLifecycleEvents` (`@spinajs/tenancy-orm`) | `NoTenantLifecycleEvents`: drops every event; `AuditTenantLifecycleEvents` (`@spinajs/tenancy-orm/audit`) writes them to the audit trail | Register a subclass whose `record(event)` keeps them; set `module` to the import that registers it, so a process without that import refuses to export or delete. |
