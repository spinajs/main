import { Injectable } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { executeSql, sql, sqlDialectOf } from '@spinajs/orm';
import type { IDriverOptions, OrmDriver, SqlDialectProfile } from '@spinajs/orm';

import { TenantPlacementDriver } from './placement-driver.js';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

function extraOf(options: IDriverOptions): Record<string, unknown> {
  const extra: unknown = options.Options;
  return isRecord(extra) ? extra : {};
}

const dialectOf = (driver: OrmDriver): SqlDialectProfile | undefined => sqlDialectOf(driver.constructor as abstract new (...args: never[]) => unknown);

// Temporary: registered first, so the driver of an engine package wins; it leaves once the PGlite suites run there.
@Injectable(TenantPlacementDriver)
export class BuiltInPostgresPlacement extends TenantPlacementDriver {
  public supports(base: OrmDriver): boolean {
    return dialectOf(base)?.grammar === 'PostgresQL';
  }

  public sharedSchemas(base: OrmDriver): string[] {
    const extra = extraOf(base.Options);
    if (dialectOf(base)?.name === 'pglite' && typeof extra.Shared !== 'string') {
      throw new NotSupported(`tenancy-orm: schema isolation on PGlite needs Options.Shared on connection ${base.Options.Name}: an instance of its own cannot be opened a second time (TEN006)`);
    }

    const schema = extra.Schema;
    if (typeof schema === 'string' && schema !== '') return [schema];
    const listed = Array.isArray(schema) ? schema.filter((s): s is string => typeof s === 'string' && s !== '') : [];
    return listed.length > 0 ? listed : ['public'];
  }

  public withSchemas(options: IDriverOptions, schemas: readonly string[]): IDriverOptions {
    return { ...options, Options: { ...extraOf(options), Schema: [...schemas] } };
  }

  public async schemaExists(base: string, schema: string): Promise<boolean> {
    // PostgreSQL skips a schema of the search path that does not exist, and the tenant would run on the shared ones alone
    const found = await executeSql(sql`SELECT 1 AS found FROM pg_namespace WHERE nspname = ${schema}`, { connection: base });
    return found.length > 0;
  }

  public async tablesIn(base: string, schema: string): Promise<ReadonlySet<string>> {
    const rows = await executeSql(sql<{ name: string }>`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ${schema}`, { connection: base });
    return new Set(rows.map((row) => row.name));
  }
}
