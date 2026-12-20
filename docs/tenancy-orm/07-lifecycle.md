# Tenant lifecycle

The lifecycle of a tenant is written in the columns that the migration `Tenants_2026_12_01_00_00_00` adds to
`tenants`: `lifecycle` (the steps of the running operation), `suspension` and the lease of the operation. A row of
`TenantModel` reads the two records with `row.lifecycleRecord()` and `row.suspensionRecord()`; both refuse a record
they cannot read with `InvalidOperation` instead of taking it as empty.

```ts
const row = await TenantModel.where('id', 'acme').first();
const failed = row?.lifecycleRecord().operation?.failed; // { step, message, at } of a provisioning that stopped
```

`TenantLifecycle` creates, suspends and resumes tenants; importing `@spinajs/tenancy-orm` registers
`DefaultTenantLifecycle`. An operation names its tenant and runs outside a tenant scope (`TenantSwitchDenied` inside
one). `export(id, { fs, path })` copies a tenant's data to a file store and `delete(id, { reason })` removes a tenant
that no longer serves; both are described in [Export and deletion of a tenant](08-export-and-delete.md). `migrate(id)` applies what a tenant's schema
misses and answers `{ status: 'migrated' | 'current' | 'skipped', executed }` (`skipped`: a tenant without a schema of
its own).

A call refused because of the state the tenant is in, or because another operation of the tenant has not finished
("is in the middle of ..."), throws `TenantStateConflict`, an `InvalidOperation` that `@spinajs/tenancy-orm` exports;
importing `@spinajs/tenancy-http/admin` maps it to 409 on every http route. The other refusals below keep their own errors.

```ts
const lifecycle = await DI.resolve(TenantLifecycle);
const acme = await lifecycle.provision({ id: 'acme', slug: 'acme', name: 'Acme Ltd', domains: ['acme.example'] }); // state 'active'
```

## Provisioning

The row is written in state `provisioning`, which `admitTenant` refuses. With schema-mode models, the steps
`placement` (`CREATE SCHEMA` on every connection that holds one, marked for this row) and `migrate` (the
`PerPlacement` migrations, with the tenant's schema alone on the search path) run first, so a tenant is never `active`
without its tables; a provisioning killed after its schema was created completes on the retry. Then each
`TenantSeeder` runs (step `seed:<name>`, by `order`, then by name, inside `runInTenant(id)`), and last the step
`activate` makes the tenant `active`. Each finished step is written into the row's `lifecycle` column. A failed step leaves the tenant
`provisioning`, and its error reaches the caller (a seeder's error is wrapped in an `InvalidOperation` that names the
seeder). Calling `provision()` again **with the same input** continues with the next step; another slug, name,
placement, domains or settings is refused (`InvalidArgument`), so is an active tenant (`ResourceDuplicated`), a suspended or
deleted one (`TenantStateConflict`), and a slug or domain of another tenant (`ResourceDuplicated`). Two seeders with one
`name` are refused before the row is written (`InvalidOperation`), and so are settings the configuration schema
refuses at a path `tenancy.config.overridable` lists (`InvalidConfiguration`, from `checkTenantSettings`, which
throws `InvalidOperation` while the configuration loads); keys at other paths are free-form settings and pass. The
settings are kept in their JSON form, as `TenantSettingsService.set()` keeps them: a `Date` is stored as its ISO
string, so a retry with the same `Date` continues, and an `undefined` key is left out; `NaN`, `Infinity`, a bigint, a
cycle, or settings over 65,535 bytes of JSON are refused before the row is written (`InvalidArgument` naming
`settings`). A seeder runs with the tenant's own settings loaded (`loadTenantSettings(id)` before each seeder), so it
reads the values its tenant sets at the paths `tenancy.config.overridable` lists, as an admitted request does; when
they cannot be read the seeder does not run and its step fails.

A `provisioning` row whose settings the schema refuses (written before `provision()` checked them, or before a schema
change) cannot be resumed: the same input is refused by the check, other input as another input. Correct the row's
`settings` through `TenantModel` and call `provision()` again with them, or give the tenant up with `delete()`, which
also takes a `provisioning` tenant whose provisioning stopped.

A domain is checked before the row is written, so two tenants provisioned at the same moment can both list it. The
registry then refuses that domain for both (`InvalidOperation`) until an operator removes it from one of the rows.

A seeder that finished and was written down does not run again. One whose process died, or whose lease was taken
over, after it finished and before the step was written down runs again. The writes a seeder makes through its own
models are not fenced by the lease: a seeder whose operation lost the lease runs to its end, and the operation that
took over may run the same seeder meanwhile. Write every seeder to be safe to repeat and to run twice at once (an
upsert on a key, not a plain insert).

## The schema of a tenant

When the application has a model declared `@Tenant({ isolation: 'schema' })`, every new tenant gets a schema:
`t_<id>` for an id of `a-z`, `0-9` and `_`, otherwise `th_` and a name with a hash of the id (PostgreSQL names are at
most 63 bytes). Pass `placement: { kind: 'schema', schema: 'customer_acme' }` to choose it; it must be a name the
driver of every schema-mode connection accepts (`schema().schemaNameRefusal()`; on PostgreSQL `a-z`, `0-9` and `_`, not starting
with a digit, at most 63 bytes, not `pg_*`, `public` or `information_schema`), no other tenant uses and no schema of the database has yet. A
driver without schema operations refuses every name with `TEN006`. The data of a migration marked `PerPlacement` is not
seeded per tenant: write a `TenantSeeder`.

The provisioning marks the schema it creates with the comment `spinajs:tenant:<id>:<token>`, where the token is a
random value only this tenant's row holds (written on the row before the schema is created). A retry continues only
with a schema that carries this row's mark, and `migrate()` runs only in such a schema: a schema that existed before,
that another tenant's row names, or that another installation on the same database made for a tenant with the same id,
is never adopted or migrated. A copy of this installation's own tenant table restored together with its schemas
carries the same tokens, so it is the same tenant. A schema created by hand has no mark: `migrate(id)` writes a token on
the row and stops with the statement, written by the driver, that marks it; a human runs it after checking the schema is
the tenant's.

A `PerPlacement` migration must not create a table that also exists in the shared schema (the outbox's `queue_outbox`,
for example): the tenant's connection would use the copy, and the shared table would never see the tenant's rows.
Provisioning and `migrate()` refuse such a schema and name the table.

## Dropping a tenant's schema

`TenantProvisioner.drop()` drops a tenant's schema only when it carries this row's mark, and only when dropping it
drops or changes nothing outside the schema. It answers `foreign` with the mark of another row, and `unmarked` with
the tables of a schema without a mark; a deletion stops at both. `SchemaTenantProvisioner` reads the mark with the
connection's `schema().schemaComment()` and drops through `schema().dropSchema()`; a driver without these refuses with
`NotSupported` (`TEN006`). `DROP SCHEMA ... CASCADE` drops every object of the schema and, with each
of them, every object that depends on one, in whatever schema it lives. So before it drops anything, `drop()` reads
from the catalog everything the `DROP` would take, of any kind, and answers `blocked` with each object named when one
of them is outside the schema. For example: a view or materialized view over a tenant table (a cross-tenant report),
a foreign key of a shared table into one, a shared column typed with a type of the schema or using one of its
collations, an index or column that uses a function, operator, operator class or text search configuration of the
schema, a default, trigger or row level security policy of a shared table that uses one of its functions or tables,
an object in another tenant's schema. It also answers `blocked` for an extension installed into the schema (an
extension is installed once per database, so one in a tenant schema serves every tenant), for an object of the schema
that belongs to an extension installed elsewhere (dropping it would drop the whole extension), and for a table of the
schema that is a partition or inheritance child of a shared table (dropping it changes the shared table). What
depends only on objects of the schema goes with it. Remove the objects outside, or change them so they no longer use
the schema, and drop again.

In the transaction of the drop, the schema is replaced by an empty tombstone of the same name, marked
`spinajs:tenant-deleted:<id>:<token>`, with a view for every table, view and sequence the schema held: a connection
that another process still holds fails on each of them (`tenant acme was deleted`) instead of reaching a shared table
or sequence of the same name. The tombstone holds no data. An operator may drop it (`DROP SCHEMA "t_acme" CASCADE`)
once every process that was running at the time of the drop has restarted.

The drop locks every table, materialized view and foreign table of the schema in one transaction, and waits at most
30 seconds for that lock: a unit of work that still holds one of them, or one of its sequences (a transaction of a
request or job admitted before the tenant was closed, a session left idle in a transaction), makes it answer `busy`,
and nothing is dropped. It does not lock the schema's views: locking a view locks every table its query reads, so a
tenant view over a shared table would lock that shared table for every tenant. The
check is one catalog query, run in that transaction while the lock is held: 0.2 to 0.3 seconds for a schema of 500
tables on PostgreSQL 16.6. A very large schema can exceed PostgreSQL's `max_locks_per_transaction` (the drop of a
schema of 500 tables holds about 7,500 locks), and the drop then fails, nothing is dropped, and the setting must be
raised.
Two things no catalog shows are not checked. A function whose body (PL/pgSQL, or SQL written as a string) uses the
schema, and a default or expression that names the schema only inside a string (`nextval('t_acme.seq'::text)`), fail
at their next call. A logical-replication subscription that includes a table of the schema fails on its next change
for that table. The lock covers the schema's tables, materialized views and foreign tables that existed when the drop
started. A shared object that uses anything else of the schema (a view, type, function, sequence, collation, operator
class or text search configuration, or a table created after the drop started), created by another session in the
instant between the check and the drop, is dropped with it: do not create objects over the schema of a tenant that is
being deleted. The drop names the schema again when it drops it, so do not rename that schema, or create one of its
name, while the tenant is being deleted. When the drop names a shared object that other shared objects depend on (a
view over that view), remove those first.

## Migrating every tenant

```bash
spinajs migrate-up --all-tenants "release 4.1"   # the shared migrations, then every active and suspended tenant
spinajs migrate-up --tenant acme                  # the shared migrations, then acme's schema
```

`migrate-up` prints one line per tenant (`migrated`, `current`, `skipped`, `FAILED - <reason>`) and exits with 1 when
one failed. `tenancy.migrations.concurrency` (default 4) tenants run at once, each on a connection of its own. One
row of the tenant table that cannot be read stops the tenant part before any tenant is migrated, and the report
names it. With `--tenant` or `--all-tenants`, `--name`, `--connection` and `--fake` are refused before anything is applied (exit code 1). `migrate-up --dry-run` prints the shared plan only
and looks at no tenant.

A migration that FAILED in a tenant's schema blocks that tenant until its outcome is recorded:
`DefaultTenantLifecycle.resolveMigration(id, name, 'applied' | 'rolled-back')`, or
`spinajs tenant:migrate-resolve <id> <name> --applied | --rolled-back`. It also works for a tenant that is
still `provisioning`: resolve the migration, then call `provision()` (or `tenant:create` with the same arguments) again. For an active or suspended tenant, run
`tenant:migrate` (or `migrate-up --tenant <id>`) after the resolve: it writes down what the schema holds now, which is
what the check below reads.
The error such a tenant reports (in `migrate-up`, `tenant:migrate` and `provision()`) names the migration and the
command for that tenant: `spinajs tenant:migrate-resolve <id> <name> --applied | --rolled-back`.

## Opening a tenant's connection

A tenant connection opens only when the tenant is not `deleting` or `deleted`, its schema carries this row's mark, and
the schema holds no copy of a table of the shared schema. Otherwise the statement fails with `TenantUnavailable`
(reason `inactive`) naming what is wrong. The check runs once per open of the connection, on the base connection: one
read of the tenant row, past the registry cache, then of the schema's comment and of the tables of the shared schemas
and of the tenant's. Nothing of it is kept for the next open, so a state, mark or migration change made meanwhile is
seen there.

With `tenancy.migrations.onPending: 'reject'` (the default) a tenant whose schema misses a `PerPlacement` migration of
the running code is refused the same way, until `migrate-up --tenant <id>` or `--all-tenants` migrated it. Run the
migrations before the new code serves. `'serve'` lets such a tenant in.

Every process that the `TenantChangeBus` reaches closes the connections of a tenant that is `deleting` or `deleted`, or
that was given another schema, when the change is announced; the next statement of an active tenant opens it again.
An announcement of a `suspended` or `provisioning` tenant closes nothing: a seeder or an export of that tenant keeps
its connection, and the tenant's requests, jobs and socket handshakes are refused anyway (see
[Who is refused, and when](#who-is-refused-and-when)). Only `suspend()` itself releases the tenant's connections, in
the process that calls it.

## Domains

`provision({ domains })` and `TenantDomainService.set(id, domains)` lower-case the host names and refuse one that
another tenant lists: the table cannot make a domain unique, so the write checks it. A `deleting` or `deleted`
tenant's domains are not changed (`TenantStateConflict`).

## Suspending and resuming

```ts
await lifecycle.suspend('acme', 'unpaid invoice 2026-11'); // 'suspended'; row.suspensionRecord() is { reason, at }
await lifecycle.resume('acme'); // 'active'; the suspension record is gone
```

`suspend(id, reason)` moves an `active` tenant to `suspended` and writes the reason and the time (database time) into
the row's `suspension` column; `resume(id)` moves a `suspended` tenant back to `active` and clears the column. Each is
one statement whose condition is the state it moves from (`active` for a suspension, `suspended` for a resume), so a
state and its reason are written together and of two calls at once only one changes the row. The model member that
writes it, `row.writeSuspension(to, suspension)`, makes only these two moves: for a tenant in any other state it changes
nothing and answers `false`, whatever state the row was read in; a move to `active` also answers `false` when the
lifecycle record changed since the row was read; a move to `active` of a row whose lifecycle record
names a deletion throws `TenantStateConflict` instead (also for a `deleting` row), and one that cannot be read `InvalidOperation`. Neither call takes the lease: a suspension does not
wait for a running operation and never writes the `lifecycle` record that operation holds. A suspension also closes
the tenant's database connections in this process (`suspend()` releases them after the statement); other processes
keep theirs, also those the `TenantChangeBus` reaches, and every process refuses new work of the tenant as below.

Refused, with the row left as it was:

- an empty reason (`InvalidArgument`);
- a tenant that is already suspended, also by a call a moment earlier (`TenantStateConflict` "is already suspended"; the
  first reason stays);
- a `provisioning`, `deleting` or `deleted` tenant (`TenantStateConflict` "cannot go from ... to suspended"). A running
  provisioning is not interrupted; its tenant is refused traffic until it is active anyway;
- a resume of a tenant that is not `suspended`, a `deleting` one included, and of a suspended tenant whose lifecycle
  record names a deletion (`TenantStateConflict`): a deletion that started is finished, never undone by a resume;
- a resume that a deletion overtook: the deletion wrote its record after the resume read the row (`ConcurrencyConflict`
  "the deletion of tenant ... started while it was resumed"). The lifecycle record as read is a condition of the
  resume's statement, so nothing is written, the tenant stays `suspended` and the deletion goes on;
- a concurrent suspend or resume that moved the tenant, or a lifecycle operation that rewrote the tenant's record,
  between the read and the statement (`ConcurrencyConflict` "tenant ... changed while it was moved to ...; try again"):
  the row is as the other call left it. Nothing was written, so calling again is safe; the next call is done or refused
  by the state it then finds;
- a resume of a tenant whose `lifecycle` record was written past tenancy-orm in another JSON form (spacing, key order):
  it never equals what the resume compares, so every resume fails (`InvalidOperation` "is not in the form tenancy-orm
  writes"). Write it back as compact JSON (the form `JSON.stringify` gives) while no lifecycle operation holds the
  tenant; set it to `NULL` only when it holds no schema token, bridges or exports you need.

The reads before the statement only choose the message; the statement's condition decides. Once read replicas serve
reads, those reads must still go to the primary, or a call is refused as a conflict instead of by its reason.

### Who is refused, and when

- The process that suspended the tenant refuses every new request, job and socket handshake of it once `suspend()`
  returned: the call announces the tenant with `tenantChanged(id)`, which forgets it in this process's registry cache.
- A process the `TenantChangeBus` reaches refuses them at once too, and keeps its open connections of the tenant's
  schema for the work already running there; with the default bus that is no other process.
- Every other process refuses them when its own cache entry of the tenant expires, at most `tenancy.registryCacheMs`
  (5000 ms by default) after `suspend()` returned. Until then it still admits new requests, jobs and socket handshakes
  of the tenant. Lower the setting where that window matters more than the reads the cache saves.

A suspension is checked where work enters the tenant through the HTTP middleware, the socket handshake or the
queue consumer. A WebSocket connection opened before the suspension is ended by `@spinajs/tenancy-http/socket`: within
5 seconds in a process the `TenantChangeBus` reaches, and otherwise by its sweep, at most `tenancy.registryCacheMs` + 5
seconds later (see [Sockets of a tenant that is no longer active](../tenancy-http/03-sockets.md#sockets-of-a-tenant-that-is-no-longer-active));
until then its messages still run in the tenant. A suspension does not stop:

- **Code that enters a tenant with `runInTenant` itself** (a scheduled task, a workflow step, your own code), and
  `forEachTenant` with a `states` list that includes `suspended`: never refused by a suspension. Such code checks the
  state itself before it enters the tenant (`admitTenant(id)` refuses a suspended tenant). `forEachTenant` with its
  default states skips the tenant from its next iteration on; a visit already started runs to its end.
- **A queue job already running.** It has no time limit: unbounded. A long job checks the state itself between its
  steps (`admitTenant(id)`) and stops when it is refused.
- **A queue job that reaches a consumer while the tenant is suspended.** It is refused for good, not held:
  `TenantQueueHook` fails it with `PermanentJobFailure` `tenant_unavailable`, so it is dropped or dead-lettered as its
  route says and does not run after `resume()`. An outbox row of the tenant is still relayed during the suspension, and
  its job is then refused the same way. Emit such work again after the resume, or keep the tenant active until its
  queue is empty.
- **An HTTP request already admitted**, a stream (server-sent events, a long download) included: it runs to its end,
  bounded only by the server's request timeouts.

Nothing checks the state again while admitted work runs, so what it writes stays.

A process that dies after the statement and before it forgot the tenant leaves it suspended with its reason; the other
processes' cache entries expire as above. Calling `suspend()` again is refused as "already suspended" and forgets the
tenant in the calling process first.

## One operation at a time

An operation holds a lease on the tenant's row (`lifecycle_owner`, `lifecycle_until`, `lifecycle_epoch`): a second
operation on the tenant is refused with `ConcurrencyConflict` until the first ends. `suspend()` and `resume()` take no
lease (above). The lease lasts 15 minutes
(`LIFECYCLE_LEASE_MS`) from its last renewal; `provision()` renews it after every step and every 5 minutes while a step
runs, so a process that died frees the tenant at most 15 minutes after its last step or renewal. Every write to the
tenant's lifecycle record, and every renewal, names the lease's owner and epoch in its condition: an operation whose
lease was taken over fails at its next such write instead of writing over the new holder, and it checks the tenant
again once it holds the lease. Two writes are not fenced: those of the seeders (above) and the activation, a
compare-and-set of the state from `provisioning` to `active`.

The lease is measured in database time: `DbClock` of `@spinajs/durable` reads the clock of the `default` connection
when the operation starts and counts on from there, so the skew between the machines does not count, only how far a
machine's clock drifts while one operation runs.
