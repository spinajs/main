import { createHash } from 'node:crypto';
import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import { MIGRATION_TABLE_NAME, MigrationRunner, extractMigrationDescriptor, extractModelDescriptor } from '@spinajs/orm';
import type { IDriverOptions, MigrationResolveAction, Orm, OrmDriver } from '@spinajs/orm';

import { TENANT_MODEL } from '../models/TenantModel.js';
import { refreshPlacedColumns } from '../placed-columns.js';
import { askSchemaDriver, askSchemaDriverAsync, isolationSchemasOf } from '../placed-read.js';
import { placementName, tenantRouter } from '../placements.js';
import { TenantModels } from '../tenant-models.js';
import { messageOf } from './announce.js';

const PLAIN_ID = /^[a-z0-9_]{1,61}$/;
const PAGE = 500;

/**
 * The schema of tenant `id`: an unquoted PostgreSQL name of at most 63 bytes, the same for the same id. The
 * hashed form starts with `th_`, which no `t_<plain id>` does, so two ids never get one name.
 */
export function tenantSchemaOf(id: string): string {
  if (PLAIN_ID.test(id)) return `t_${id}`;
  const digest = createHash('sha256').update(id).digest('hex').slice(0, 16);
  return `th_${id.replace(/-/g, '_').slice(0, 43)}_${digest}`;
}

/** The connections that hold schema-mode models; each holds one schema per tenant. */
export function placedBaseDrivers(orm: Orm): OrmDriver[] {
  const names = tenantRouter()?.placedBases(orm) ?? new Set<string>();
  return [...names].flatMap((name) => {
    const driver = orm.Connections.get(name);
    return driver === undefined ? [] : [driver];
  });
}

/** The driver of every base judges the name: a base whose driver has no schema operations refuses it (TEN006). */
export function checkTenantSchema(schema: string, bases: readonly OrmDriver[]): void {
  if (bases.length === 0) throw new InvalidArgument(`tenancy-orm: no schema-mode connection can judge the schema name "${schema}"`, 'placement');
  for (const base of bases) {
    if (isolationSchemasOf(base).includes(schema)) throw new InvalidArgument(`tenancy-orm: "${schema}" is the shared schema of connection ${base.Options.Name}`, 'placement');
    const refusal = askSchemaDriver(base, () => base.schemaNameRefusal(schema));
    if (refusal !== undefined) throw new InvalidArgument(`tenancy-orm: "${schema}" is not a schema name a tenant can have on connection ${base.Options.Name} (${refusal})`, 'placement');
  }
}

/** Two tenants never share a schema. */
export async function assertSchemaFree(id: string, schema: string): Promise<void> {
  let after = '';
  // spinajs-orm-ignore ORM102: deliberate paging, one query per PAGE tenants
  for (;;) {
    const rows = await DI.resolve(TENANT_MODEL).query().whereNotNull('placement').where('id', '>', after).orderBy('id').take(PAGE);
    const holder = rows.find((row) => row.id !== id && row.state !== 'deleted' && row.placement?.schema === schema);
    if (holder !== undefined) throw new ResourceDuplicated(`tenancy-orm: the schema "${schema}" is the placement of tenant "${holder.id}"`);
    const last = rows.at(-1);
    if (last === undefined || rows.length < PAGE) return;
    after = last.id;
  }
}

export const migrationConnectionName = (base: string, schema: string): string => `${base}#${schema}`;

// The tenant schema alone on the search path: the run creates its tracking table there and cannot see the shared one.
function migrationOptions(base: OrmDriver, name: string, schema: string): IDriverOptions {
  return askSchemaDriver(base, () => base.optionsForSchemas([schema], { ...base.Options, Name: name, Replicas: undefined, DefaultConnection: false }));
}

export interface SchemaMigration {
  /** Class names, in the order they ran now. */
  readonly executed: string[];
  /** Every `PerPlacement` migration the schema holds after the run, sorted. */
  readonly applied: string[];
}

/** The tables of the schema-mode models on `base`: the only tables a tenant schema may share a name with the shared schema. */
export function placedTablesOf(orm: Orm, base: OrmDriver): string[] {
  const models = DI.resolve(TenantModels);
  return orm.Models.flatMap((info) => {
    const descriptor = extractModelDescriptor(info.type);
    const driver = descriptor?.Connection ? orm.Connections.get(descriptor.Connection) : undefined;
    const placed = models.isolationOf(info.type) === 'schema';
    return placed && driver?.Options.Name === base.Options.Name && descriptor?.TableName ? [descriptor.TableName] : [];
  });
}

/**
 * Tables of `schema` that shadow a shared table of `base`: the tenant connection's path names the tenant schema first,
 * so a copy of a shared table there (`queue_outbox`) would take the tenant's rows away from everything that reads the
 * shared one. The schema-mode tables and the migration bookkeeping are expected there.
 */
export async function sharedCopiesIn(orm: Orm, base: OrmDriver, schema: string): Promise<string[]> {
  const tablesIn = (s: string): Promise<ReadonlySet<string>> => askSchemaDriverAsync(base, () => base.tablesIn(s));
  const shared = new Set((await Promise.all(isolationSchemasOf(base).map(tablesIn))).flatMap((tables) => [...tables]));
  const expected = new Set(placedTablesOf(orm, base));
  const bookkeeping = base.Options.Migration?.Table ?? MIGRATION_TABLE_NAME;
  return [...(await tablesIn(schema))].filter((name) => shared.has(name) && !expected.has(name) && name !== bookkeeping && !name.startsWith(`${bookkeeping}_`)).sort();
}

// The ORM's refusal names migrate-resolve, which resolves the shared connection, not this tenant's schema.
async function withResolveHint(runner: MigrationRunner, connection: string, placement: string, tenant: string, err: unknown): Promise<unknown> {
  const entries = await runner.status({ connection, placement, readOnly: true }).catch(() => []);
  const failed = entries.find((entry) => entry.failed)?.name;
  if (failed === undefined) return err;
  return new InvalidOperation(`${messageOf(err)}; for tenant "${tenant}" record what happened with spinajs tenant:migrate-resolve ${tenant} ${failed} --applied | --rolled-back`, err);
}

/** Runs the `PerPlacement` migrations of every placed connection in `schema` of `tenant`, one connection after the other. */
export async function migrateTenantSchema(orm: Orm, schema: string, tenant: string): Promise<SchemaMigration> {
  const runner = new MigrationRunner(orm);
  const executed: string[] = [];
  const applied = new Set<string>();
  for (const base of placedBaseDrivers(orm)) {
    const name = migrationConnectionName(base.Options.Name, schema);
    orm.addConnection(name, migrationOptions(base, name, schema));
    let ran: boolean;
    try {
      const result = await runner.up(undefined, { connection: base.Options.Name, placement: name }).catch(async (err: unknown) => {
        throw await withResolveHint(runner, base.Options.Name, name, tenant, err);
      });
      ran = result.executed.length > 0;
      executed.push(...result.executed.map((migration) => migration.constructor.name));
      for (const entry of await runner.status({ connection: base.Options.Name, placement: name, readOnly: true })) {
        if (entry.applied) applied.add(entry.name);
      }
    } finally {
      await orm.removeConnection(name);
    }
    // Before the copy check: a refused run has created its tables, and the run after it executes nothing.
    if (ran) await refreshPlacedColumns(schema);
    const copies = await sharedCopiesIn(orm, base, schema);
    if (copies.length > 0) {
      throw new InvalidOperation(`tenancy-orm: the schema "${schema}" holds ${copies.join(', ')}, a table of the shared schema of connection ${base.Options.Name}; a PerPlacement migration created it, and the tenant's connection would read and write it instead of the shared one. Drop it there and keep that migration shared`);
    }
  }
  return { executed, applied: [...applied].sort() };
}

/** Removes this process's connections of `tenant`; the next statement opens them again with what the registry says. */
export async function releaseTenantConnections(orm: Orm, tenant: string): Promise<string[]> {
  const router = tenantRouter();
  if (router === undefined) return [];
  const removed: string[] = [];
  for (const base of router.placedBases(orm)) {
    const name = placementName(base, tenant);
    if (!orm.Connections.has(name)) continue;
    await orm.removeConnection(name);
    removed.push(name);
  }
  return removed;
}

/** Records the outcome of the FAILED `PerPlacement` migration `name` in `schema`. */
export async function resolveTenantMigration(orm: Orm, schema: string, name: string, action: MigrationResolveAction): Promise<void> {
  const migration = orm.Migrations.find((m) => m.name === name);
  const descriptor = migration === undefined ? undefined : extractMigrationDescriptor(migration.type);
  const base = descriptor?.Connection ? orm.Connections.get(descriptor.Connection) : undefined;
  if (base === undefined || descriptor?.PerPlacement !== true) throw new InvalidArgument(`tenancy-orm: ${name} is not a PerPlacement migration of this application`, 'name');

  const connection = migrationConnectionName(base.Options.Name, schema);
  orm.addConnection(connection, migrationOptions(base, connection, schema));
  try {
    await new MigrationRunner(orm).resolve(name, action, { connection: base.Options.Name, placement: connection });
  } finally {
    await orm.removeConnection(connection);
  }
}
