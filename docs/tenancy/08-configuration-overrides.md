# Configuration overrides per tenant

Inside a tenant's scope the configuration reads the tenant's [configuration branch](../configuration/11-configuration-branches.md) `tenant:<id>`: `get`, `@Config` and every service that reads the configuration see the tenant's values at the paths the application allows. Outside a tenant, and across all tenants, every read answers the shared value.

Because every request admitted into a tenant reads that branch, whatever `tenancy.config.overridable` holds, the [configuration api](../configuration-http/01-configuration-api.md) of `@spinajs/configuration-http` answers it 403 (`ConfigScopeRefused`): that api serves the shared rows only. Call it outside a tenant scope or across all tenants.

## Allowing paths

```ts
// config
tenancy: { config: { overridable: ['mail.from', 'mail.enabled', 'limits.exports'] } }
```

Only listed paths, and paths below them, are read from a tenant's settings. A listed child does not open its parent (`mail.from` listed: a tenant's `mail.retries` is never read). A path under `tenancy`, `db`, `authz`, `authn`, `audit`, `fs`, `system`, `process`, `configuration`, `configuration_db_source`, `https`, `logger`, `telemetry`, `otel` or `cache` fails the boot with `InvalidConfiguration` (`tenancy.config.overridable.0 must NOT be valid`), and so does a `__proto__` / `constructor` / `prototype` segment, a malformed path (`mail..from`, a list that is not an array) and a key under `tenancy.config` other than `overridable`: the configuration schema refuses them all. The closed roots are a backstop, not the control: list leaf paths, never a secret, a credential or a security switch.

## Where a tenant's values come from

1. **Sources, for tenants known in advance:** `$branches['tenant:acme']` in a config file, or rows with `Scope` `tenant:acme` in the database. They are loaded and checked with the configuration and trusted like the rest of that source (the allow list does not filter them).
2. **The tenant's settings, at run time:** `TenantRecord.settings` in the configuration's shape (`{ mail: { from } }`) or as a dotted key (`'mail.from'`, which wins), at the listed paths. They win over the source values of the same tenant.

## When settings are loaded

`admitTenant()` and `forEachTenant()` load the tenant's settings into the process; `loadTenantSettings(id)` does it for code that enters with `runInTenant` alone. A read of a listed root for a tenant not loaded throws `TenantSettingsUnavailable`. Settings older than `tenancy.registryCacheMs` are answered and read again in the background; a failed read keeps the last values and warns once per `registryCacheMs`. A process keeps the settings of at most 10,000 tenants.

## Checked values

The configuration checks the settings against the module schemas once per settings object: a stored `'false'` at a boolean path reads `false`; a refused value is dropped for its path with a warning, and the tenant keeps its other values. Values under one root that pass alone but that the schemas refuse together are all dropped, with one warning naming the root; the tenant then keeps its values under its other roots (see [providers](../configuration/11-configuration-branches.md#values-known-only-at-run-time-providers)). `checkTenantSettings(settings)` runs the same check before you write settings and throws `InvalidConfiguration` naming the key, also for a value that holds a `__proto__`, `constructor` or `prototype` key at any depth (a value the configuration would drop), and `InvalidOperation` while the configuration loads. With the tenant table of `@spinajs/tenancy-orm`, [`TenantLifecycle.provision()`](../tenancy-orm/07-lifecycle.md#provisioning) and [`TenantSettingsService`](../tenancy-orm/01-tenant-table.md#writing-a-tenants-settings) run this check; the service also writes only listed paths and loads the tenant's settings again. After writing settings by other means, invalidate the registry cache (`(await tenantRegistry()).invalidate(id)`) and call `loadTenantSettings(id)`.

## Values copied at boot

A value read once (a constructor, `resolve()`, `@AutoinjectService`, a field) keeps the first unit of work's value: see [reads that copy a value once](../configuration/11-configuration-branches.md#reads-that-copy-a-value-once).
