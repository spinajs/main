import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { MIGRATION_TABLE_NAME, extractModelDescriptor } from '@spinajs/orm';
import type { Orm, OrmDriver } from '@spinajs/orm';

import { askSchemaDriver, askSchemaDriverAsync, isolationSchemasOf } from '../placed-read.js';
import { TenantModels } from '../tenant-models.js';

/** The driver of every base judges the name: a base whose driver has no schema operations refuses it (TEN006). */
export function checkTenantSchema(schema: string, bases: readonly OrmDriver[]): void {
  if (bases.length === 0) throw new InvalidArgument(`tenancy-orm: no schema-mode connection can judge the schema name "${schema}"`, 'placement');
  for (const base of bases) {
    if (isolationSchemasOf(base).includes(schema)) throw new InvalidArgument(`tenancy-orm: "${schema}" is the shared schema of connection ${base.Options.Name}`, 'placement');
    const refusal = askSchemaDriver(base, () => base.schema().schemaNameRefusal(schema));
    if (refusal !== undefined) throw new InvalidArgument(`tenancy-orm: "${schema}" is not a schema name a tenant can have on connection ${base.Options.Name} (${refusal})`, 'placement');
  }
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
 * shared one. The schema-mode tables and the migration bookkeeping are expected there. `present`: the tables of
 * `schema` when the caller has just read them.
 */
export async function sharedCopiesIn(orm: Orm, base: OrmDriver, schema: string, present?: ReadonlySet<string>): Promise<string[]> {
  const tablesIn = (s: string): Promise<ReadonlySet<string>> => askSchemaDriverAsync(base, () => base.schema().tablesIn(s));
  const shared = new Set((await Promise.all(isolationSchemasOf(base).map(tablesIn))).flatMap((tables) => [...tables]));
  const expected = new Set(placedTablesOf(orm, base));
  const bookkeeping = base.Options.Migration?.Table ?? MIGRATION_TABLE_NAME;
  return [...(present ?? (await tablesIn(schema)))].filter((name) => shared.has(name) && !expected.has(name) && name !== bookkeeping && !name.startsWith(`${bookkeeping}_`)).sort();
}
