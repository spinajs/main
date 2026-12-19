# The tenant table

`@spinajs/tenancy-orm` keeps tenants in the table `tenants` and serves it as the tenant registry.

```json
{ "tenancy": { "registry": "DbTenantRegistry" } }
```

## The table

The migration `Tenants_2026_11_16_00_00_00` creates it on the connection alias `tenancy`, which is the default
connection unless the application maps it:

```json
{ "db": { "Aliases": { "tenancy": "control" } } }
```

| Column | Type | Meaning |
|---|---|---|
| `id` | `varchar(64)`, primary key | the tenant id: 1 to 64 characters of `[a-z0-9_-]`, never reused |
| `slug` | `varchar(64)`, unique | display identifier, may change |
| `name` | `varchar(128)` | display name |
| `state` | `varchar(16)` | `provisioning`, `active`, `suspended`, `deleting` or `deleted` |
| `domains` | `text` | the tenant's host names, lower-case, comma-joined |
| `placement` | `text`, nullable | JSON, `{ "kind": "schema", "schema": "..." }` |
| `settings` | `text` | JSON object |
| `created_at`, `updated_at` | `datetime` | |
| `lifecycle`, `suspension` | `text`, nullable | JSON, written by [the tenant lifecycle](07-lifecycle.md); read with `row.lifecycleRecord()` and `row.suspensionRecord()` |
| `lifecycle_owner`, `lifecycle_until`, `lifecycle_epoch` | `varchar(64)`, `bigint`, `int` (default 0) | the lease of the lifecycle operation that holds the tenant |

The last five columns come with the migration `Tenants_2026_12_01_00_00_00`. The index `tenants_state` covers `state`. `TENANTS_TABLE` and `TENANCY_CONNECTION` export the table name and the
connection alias.

`id`, `slug` and `domains` compare case-sensitively on every database. Importing `@spinajs/tenancy-orm` registers the model and
the migration, so the table is created with the application's other migrations, also when the registry in use is
another one.

`TenantModel` is a shared table, not a tenant model: it is never declared with `@Tenant()`. Code running inside one
tenant can read every tenant's row through it. Nothing in the package exposes the table to a request; an application
that serves tenant data over HTTP must not hand out `TenantModel` rows itself.

## Lookups

`DbTenantRegistry` implements `TenantRegistry`:

- `get(id)` reads one tenant; a value that is not a tenant id finds nothing.
- `find({ slug })` and `find({ domain })` read one tenant. With both, the slug decides and the domain is not checked,
  where `ConfigTenantRegistry` requires both to match; `admitTenant` always passes one of them. Both are compared for
  equality, never as a pattern or a suffix: `evil-acme.example` does not find the tenant of `acme.example`. A domain is
  trimmed and compared in lower case; a value that is not a host name finds nothing. The table does not make a domain
  unique: when two tenants list one domain, `find` throws.
- `list({ states })` yields every tenant in id order, 200 rows a page.

A row the registry cannot read is never handed out: an id that is not a tenant id, an unknown `state`, a `placement`
other than `null` or a schema placement and a `settings` value that is not an object throw `InvalidOperation`, and JSON
that does not parse fails the lookup. `admitTenant` of `@spinajs/tenancy` then refuses the tenant instead of admitting it.

These statements run in any tenant scope, and with none: the tenant table is where a scope is looked up.

The registry depends on the `Orm` through DI, so resolving it resolves the `Orm` first and the registry works in a
process where nothing else resolved the `Orm` yet: `spinajs <command> --tenant acme` looks the tenant up before the
command runs. Create it through DI only (`tenancy.registry`, `DI.resolve(DbTenantRegistry)`, a subclass resolved by
DI); `new DbTenantRegistry()` gets no `Orm`. The CLI has no
app entry: a CLI process registers `DbTenantRegistry` only when a file it loads imports `@spinajs/tenancy-orm` and the
database driver, such as the application's configuration or a file of its own `system.dirs.cli` folder; otherwise
`--tenant` fails with `tenancy.registry "DbTenantRegistry": no TenantRegistry is registered under that name`. The
lookup boots the `Orm` as an application, so a migration command (`migrate-up`, `tenant:rls`) cannot take `--tenant`
over this registry: it then fails with `resolveMigrationTool() needs the boot guard disabled`.

`row.toRecord()` is the conversion the registry uses, with the same checks, for code that reads `TenantModel`
rows itself.

## Extending the tenant model

The tenant table's model class comes from DI under the token `TENANT_MODEL`, `TenantModel` by default. Register a
subclass under it before the `Orm` resolves, and import the subclass before that too:

```ts
import { DI } from '@spinajs/di';
import { Connection, Model } from '@spinajs/orm';
import { TENANCY_CONNECTION, TENANTS_TABLE, TENANT_MODEL, TenantModel } from '@spinajs/tenancy-orm';

@Connection(TENANCY_CONNECTION)
@Model(TENANTS_TABLE)
export class AppTenant extends TenantModel {
  public billingPlan(): string {
    return (this.settings.plan as string | undefined) ?? 'free';
  }
}

// before the Orm resolves, e.g. in the file that imports @spinajs/tenancy-orm
DI.register(() => AppTenant).asToken(TENANT_MODEL);
```

The registry, the lifecycle and the state and settings services query `AppTenant` from then on, and the rows they read
are `AppTenant` instances. The records they hand out stay `TenantRecord`. The subclass maps the same table, so a new
column needs a migration of the tenant table.

Override `toRecord()` to change what callers of the registry see. Call `super.toRecord()` first, so the row is checked,
and keep the result frozen:

```ts
public override toRecord(): TenantRecord {
  const record = super.toRecord();
  return Object.freeze({ ...record, settings: Object.freeze({ ...record.settings, plan: this.billingPlan() }) });
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `DbTenantRegistry` | `TenantRegistry`, `@Injectable` at import; chosen by `tenancy.registry` | `ConfigTenantRegistry` of `@spinajs/tenancy` | `DbTenantRegistry` | Set `tenancy.registry: 'DbTenantRegistry'`; subclass it to override `byDomain(domain)` or `pageSize` (200) |
| `TenantStateService` | `TenantStateService`, `@Injectable()` | itself | none | Subclass and register with `DI.register(MyStates).as(TenantStateService)`; `current(id)` reads the row |
| `TenantSettingsService` | `TenantSettingsService`, `@Injectable()` | itself | none | Subclass and register with `DI.register(MySettings).as(TenantSettingsService)`; `current(id)` reads the row |

## States

```
provisioning -> active <-> suspended -> deleting -> deleted
provisioning -> deleting                 (a provisioning that did not finish)
```

```ts
import { DI } from '@spinajs/di';
import { TenantStateService } from '@spinajs/tenancy-orm';

const states = await DI.resolve(TenantStateService);
await states.transition('t1', 'suspended');
```

`transition` writes the state only. Write `state` and `suspension` only through `TenantStateService.transition` and
`TenantLifecycle`; a plain update of `TenantModel` (`TenantModel.update({ state })`, `row.state = ...; row.update()`)
checks neither the state machine nor a started deletion. To suspend a tenant with its reason, and to resume it, call
`TenantLifecycle.suspend(id, reason)` and `resume(id)` ([the tenant lifecycle](07-lifecycle.md#suspending-and-resuming)).
`transition` refuses a move to `active` once the tenant's lifecycle record names a deletion, with the refusal `resume()`
gives (a deletion that started is finished, never undone), and a lifecycle record it cannot read is refused the same
way. A move to `active`, from `suspended` or from `provisioning`, also has the lifecycle record as read as a condition
of its statement: a deletion that records itself after the move read the row (from `provisioning`: one that takes over
an abandoned provisioning) makes it fail with `ConcurrencyConflict` ("the deletion of tenant ... started while it was
resumed" or "... activated"), the tenant stays in its state and the deletion goes on. A record written by hand in
another JSON form is refused with `InvalidOperation` ("is not in the form tenancy-orm writes"). A move to `active` clears the suspension record.
`suspend()` / `resume()` do not call `transition`, so an override of it does not see them.

`nextStates(from)` lists the states a tenant may move to, `canTransition(from, to)` checks one step, and
`isTenantState(value)` checks a value.

`transition` throws `TenantUnavailable` for an unknown tenant, `TenantStateConflict` (an `InvalidOperation`) for a
step the machine does not have or for a move to `active` of a tenant whose deletion started, `InvalidOperation` for a
move to `active` of a tenant whose lifecycle record cannot be read or is written by hand in another JSON form, and `ConcurrencyConflict` when the tenant left its state while the call was running (for
a move to `active`, also when a lifecycle operation rewrote its record meanwhile; a retry then succeeds): the update
names the old state in
its condition, so of two concurrent moves from one state only one changes the row. A row the registry cannot read is still moved,
so that a broken tenant can be suspended or deleted; `transition` then throws `InvalidOperation` when it reads the row
back, after it dropped the tenant from the cache.

`@spinajs/tenancy` reads `DbTenantRegistry` through a cache (`tenancy.registryCacheMs`, 5000 by default). A successful
`transition` announces the tenant with `tenantChanged(id)`, which drops it from the cache of every process the
`TenantChangeBus` reaches; with the default bus that is the replica that made the change, and other replicas see it when
their entry expires; with [`@spinajs/tenancy-cache`](../tenancy-cache/README.md#tenant-changes-on-every-process) it is
every replica the cache tag bus reaches. A row changed past the service is seen after the same delay, or at once after `tenantChanged(id)`.
Inside a transaction of the tenancy connection the announcement waits for the commit, and a rollback drops it. A
failure to announce, or to read the settings again after a write, is logged, not thrown: the write is already committed.

## Writing a tenant's settings

```ts
import { DI } from '@spinajs/di';
import { TenantSettingsService } from '@spinajs/tenancy-orm';

const settings = await DI.resolve(TenantSettingsService);
await settings.set('acme', 'mail.from', 'billing@acme.example');   // stored as { mail: { from: ... } }
await settings.unset('acme', 'mail.from');
```

`set(id, path, value)` and `unset(id, path)` write a tenant's [configuration overrides](../tenancy/08-configuration-overrides.md)
and return the tenant record as the registry reads it.

**The service does no authorization.** Whoever may call it can change, for the tenant it names, every path the
application lists. The caller guards: authorize the caller for that tenant, and take the id from the route the caller
was authorized for (`PUT /tenants/:tenant/settings` passes `:tenant`) or from `currentTenant()`, never from a request
body. `TenantMismatch` (below) catches a mistake, not an attacker: code that leaves its scope with `runAcrossTenants`
passes it.

- `path` must be one of the paths `tenancy.config.overridable` lists, exactly. Any other path, a free-form key such as
  `plan`, a parent or a child of a listed path and every path under a closed root (`db`, `authn`, `tenancy`, ...) are
  refused with `InvalidArgument` before the row is read. To change one key of a listed object, `set` the whole object.
  Free-form settings are written at provisioning or through `TenantModel`.
- The value is checked in its JSON form, the form the `settings` column stores (a `Date` becomes its ISO text, an
  `undefined` key is left out); a value without one (`undefined`, a function, a cycle) is refused with `InvalidArgument`,
  and so is `NaN`, `Infinity` or `-Infinity` at any depth (JSON would store `null`).
- A tenant's whole settings object, after the change, holds at most 65,535 bytes of JSON (UTF-8 bytes, what a MySQL
  `TEXT` column holds). A `set` that takes it over the limit throws `InvalidArgument` naming the limit and the size it
  measured, and writes nothing. An `unset` is never refused for its size.
- `checkTenantSettings` checks the whole resulting settings object: every value at a listed path must pass the
  configuration schema and hold no `__proto__`, `constructor` or `prototype` key at any depth. A refusal throws
  `InvalidConfiguration` and writes nothing: the row is written in one statement or not at all. A value stored before at
  another listed path that the schema now refuses makes every `set` fail until it is `unset`.
- **A listed path that no configuration schema declares is stored as written**, unchecked apart from the reserved keys,
  and the configuration serves it as stored, unless the schema of its root is closed: then the read drops it with a
  warning. List only paths a schema declares.
- Inside a tenant scope only that tenant's settings are written; another id throws `TenantMismatch`. With no scope and
  across all tenants (`runAcrossTenants`) the call writes the tenant it names: that is the platform's form.
- An unknown tenant throws `TenantUnavailable`. A tenant that is `deleting` or `deleted` throws `TenantStateConflict`:
  its settings are not changed any more. A `provisioning`, `active` or `suspended` tenant is written, so an operator
  can fix the configuration of a suspended tenant before resuming it.

After the write the service drops the tenant from the registry cache and loads its settings again, so the next read in
this process answers the new value, also when a background refresh that read the old row was still running. One gap
stays: a request admitted at the same moment, whose registry read began before the write, can put the old settings
back in this process until the next admission or refresh of the tenant. Other processes see the new value once their
copy is older than `tenancy.registryCacheMs` (5000 by default): a request, which admits the tenant, after at most `tenancy.registryCacheMs`; code that reads without
admitting gets the old value at the first read past that interval, which starts the refresh, and the new one after it,
at most about twice the interval after the write. A failed refresh keeps the last settings and is tried again one
`tenancy.registryCacheMs` later. With `tenancy.registryCacheMs: 0` only an admission or `loadTenantSettings` reads them again.
Inside a transaction of the tenancy connection the announcement waits for the commit, and a rollback drops it. A
failure to announce, or to read the settings again after a write, is logged, not thrown: the write is already committed.

Each write reads the tenant's whole settings object, changes one path and writes the whole object back. In one process
the writes of one tenant through the container's `TenantSettingsService` take turns, so parallel calls (a settings form that saves each field with its own request to
one replica) all keep their change; writes of different tenants do not wait for each other, and a refused write does
not fail or stop the ones queued behind it. **Two processes that write the same tenant's settings at the same
moment can lose one of the two changes**: each stored object is the complete, checked result of one call, but the
other call's change is gone although that call succeeded.

## Related

- [Tenant models](02-tenant-models.md): confine the rows of the tenants this table lists.
- [`@spinajs/orm`](../orm/01-connections.md): the migration and the `db.Aliases` mapping of the `tenancy` connection.
