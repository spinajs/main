# Migrate every tenant's schema

`spinajs migrate-up --all-tenants "<reason>"` migrates every tenant's schema (see [Migrating every tenant](../07-lifecycle.md#migrating-every-tenant)). Keep this recipe for a deploy command of your own.

A release adds a column to a schema-mode table, and every tenant schema needs it before the new version serves that tenant. `migrate-up` without `--tenant` or `--all-tenants` migrates the shared tables only. This recipe writes a deploy command that applies the `PerPlacement` migrations in the schema of each tenant, creates a missing schema, and reports the tenants that failed without stopping the rest.

## When to use

- Your application has `@Tenant({ isolation: 'schema' })` models ([Choose where each tenant's rows live](02-choose-where-tenant-rows-live.md)).
- A deploy changes their tables, or a new tenant needs its schema before its first request.

Row-mode tenants need none of this: their tables are shared, and `npx spinajs migrate-up` changes them once for every tenant.

## What you need

- Packages: `@spinajs/tenancy-orm`, `@spinajs/orm`, `@spinajs/orm-postgres`, `@spinajs/cli`, `@spinajs/log`
- Migrations marked `@Migration('default', { PerPlacement: true })`
- Tenants with a `placement` in the tenant registry
- A command folder listed in `system.dirs.cli`: see [Write your first command](../../cli/recipes/01-first-command.md)

## Steps

1. Write the command. For each tenant with a placement it registers a connection whose search path is the tenant's schema alone, applies the `PerPlacement` migrations of `default` on it, and removes it again.

```ts sample
import '@spinajs/orm-postgres';
import { CliCommand, Command } from '@spinajs/cli';
import { Log, Logger } from '@spinajs/log';
import { executeSql, resolveMigrationTool, sql } from '@spinajs/orm';
import type { OrmDriver, OrmMigrator } from '@spinajs/orm';
import { tenantRegistry } from '@spinajs/tenancy';
import type { TenantRecord } from '@spinajs/tenancy';
import '@spinajs/tenancy-orm';

// The name is written into DDL, which takes no bindings.
const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

async function ensureSchema(base: OrmDriver, schema: string): Promise<void> {
  if (!SCHEMA_NAME.test(schema)) throw new Error(`schema name "${schema}" is not a plain identifier`);
  if (await base.schema().schemaExists(schema)) return;
  await executeSql(sql`CREATE SCHEMA ${sql.raw(`"${schema}"`)}`, { connection: base.Options.Name });
}

async function migrateTenant(migrator: OrmMigrator, base: OrmDriver, tenant: TenantRecord, schema: string): Promise<string[]> {
  const orm = migrator.Orm;
  const name = `${base.Options.Name}#${tenant.id}`;

  // the tenant's schema alone: the run then keeps its tracking and lock tables there
  orm.addConnection(name, base.optionsForSchemas([schema], { ...base.Options, Name: name, Replicas: undefined }));
  try {
    const executed = await migrator.migrate({ connection: base.Options.Name, placement: name });
    return executed.map((migration) => migration.constructor.name);
  } finally {
    await orm.removeConnection(name);
  }
}

@Command('tenant-schemas:migrate', 'Applies the PerPlacement migrations in the schema of every tenant')
export class MigrateTenantSchemas extends CliCommand {
  @Logger('tenancy')
  protected Log: Log;

  public async execute(): Promise<void> {
    const migrator = await resolveMigrationTool();
    const base = migrator.Orm.Connections.get('default');
    if (base === undefined) throw new Error('no connection "default"');

    const failed: string[] = [];
    for await (const tenant of (await tenantRegistry()).list({ states: ['active', 'suspended'] })) {
      // a row-mode tenant: migrate-up already changed its tables
      if (tenant.placement === undefined) continue;

      const schema = tenant.placement.schema;
      try {
        await ensureSchema(base, schema);
        const executed = await migrateTenant(migrator, base, tenant, schema);
        this.Log.info({ tenant: tenant.id, schema, executed }, 'tenant ${tenant} (${schema}) is current, applied now: ${executed}');
      } catch (err) {
        failed.push(tenant.id);
        this.Log.error({ error: err, tenant: tenant.id, schema }, 'tenant ${tenant} (${schema}) failed');
      }
    }

    if (failed.length > 0) throw new Error(`tenant schemas not migrated: ${failed.join(', ')}`);
  }
}
```

2. Run it in the deploy, after the shared migrations and before the new version starts:

```sh
npx spinajs migrate-up                # shared tables, the tenants table included
npx spinajs tenant-schemas:migrate    # every tenant schema
```

3. Start the application. At boot it reads the columns of the schema-mode models from the first active tenant with a placement. A process that keeps running through the migration reads them again with `refreshPlacedColumns(schema)`:

```ts sample
import { refreshPlacedColumns } from '@spinajs/tenancy-orm';

export async function afterTenantMigration(schema: string): Promise<void> {
  // statements keep the old columns while this reads; a failed read keeps them too
  await refreshPlacedColumns(schema);
}
```

## How it works

```mermaid
sequenceDiagram
  participant Cmd as tenant-schemas:migrate
  participant Registry as Tenant registry
  participant Orm
  participant Runner as OrmMigrator
  participant DB
  Cmd->>Registry: list active and suspended tenants
  loop each tenant with a placement
    Cmd->>DB: schema().schemaExists, CREATE SCHEMA when missing
    Cmd->>Orm: addConnection default#acme, search path t_acme
    Cmd->>Runner: migrate connection default, placement default#acme
    Runner->>DB: PerPlacement migrations, tracking rows in t_acme
    Cmd->>Orm: removeConnection default#acme
  end
```

- `@Migration('default', { PerPlacement: true })` takes a migration out of every run on `default` itself, so `migrate-up` never creates the table in the shared schema.
- `migrator.migrate({ connection, placement })` applies the marked migrations of `connection`, and only those, on the placement connection. The placement keeps its own `spinajs_migration` table, so each tenant schema records its own state.
- `optionsForSchemas()` is the ORM driver's: on PostgreSQL it sets `Options.Schema` and the connection opens with that search path. The command holds no database specifics beyond the `CREATE SCHEMA` it writes.
- `resolveMigrationTool()` boots the Orm without the pending-migration check, as `migrate-up` does. The command runs with no tenant scope; the tenant connections of `TenantConnectionRouter` are not involved.

Details: [Migrations per placement](../../orm/10-migrations.md#migrations-per-placement), [Schema mode](../05-schema-mode.md).

## Variations

- **One tenant.** Run `migrateTenant()` for one record from `(await tenantRegistry()).get(id)`, for example right after you create a tenant and before you make it active.
- **Preview.** `migrator.Runner.pending(undefined, 'default', name)` lists what a placement run would apply, after `addConnection()`.
- **A failed tenant.** Its schema keeps a FAILED row and later runs on it stop there. Fix the schema, then `migrator.Runner.resolve(migration, 'rolled-back', { connection: 'default', placement: name })` and run again.

## Pitfalls

- **`TenantLifecycle.migrate(id)`** answers `{ status: 'skipped' }` in this version: it does not apply placement migrations. Use a command like the one above.
- **Starting before the schema is complete.** A tenant connection refuses to open while its schema lacks a schema-mode table (`InvalidOperation` "... is missing in schema ..."), so migrate before the tenant's first request.
- **Models in `up()` or `data()`.** A model looks its connection up, which is not the placement connection, and the command runs outside any tenant scope, so a schema-mode model throws `TenantRequired`. Write the tenant's tables through the `connection` passed to `up()`.
- **Shared tables inside a `PerPlacement` migration.** The placement connection's search path is the tenant schema alone: a shared table is reached only by its schema-qualified name.
- **Different columns per tenant.** All tenants are assumed to have the same columns, which are read from one schema. Do not leave some tenants on the old version.

## See also

- [Schema mode](../05-schema-mode.md)
- [Migrations](../../orm/10-migrations.md)
- [Change the schema with a migration](../../orm/recipes/08-change-the-schema-with-a-migration.md)
- [Run a job for every tenant](../../tenancy/recipes/04-run-a-job-for-every-tenant.md)
