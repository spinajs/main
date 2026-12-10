import { Injectable } from '@spinajs/di';
import { executeSql, sql, sqlDialectOf } from '@spinajs/orm';
import type { IDriverOptions, OrmDriver } from '@spinajs/orm';
import { POSTGRES_SQL_DIALECT, PostgresOrmDriver, searchPathOf } from '@spinajs/orm-postgres';
import { TenantPlacementDriver } from '@spinajs/tenancy-orm';

/** Schema mode on PostgreSQL: a tenant connection reads the tenant's schema first, then the schemas of its base connection. */
@Injectable(TenantPlacementDriver)
export class PostgresTenantPlacement extends TenantPlacementDriver {
  public supports(base: OrmDriver): boolean {
    // PGlite extends the PostgreSQL driver and has a placement driver of its own
    return base instanceof PostgresOrmDriver && sqlDialectOf(base.constructor as abstract new (...args: never[]) => unknown)?.name === POSTGRES_SQL_DIALECT.name;
  }

  public sharedSchemas(base: OrmDriver): string[] {
    return searchPathOf(base.Options) ?? ['public'];
  }

  public withSchemas(options: IDriverOptions, schemas: readonly string[]): IDriverOptions {
    const extra: unknown = options.Options;
    return { ...options, Options: { ...(extra !== null && typeof extra === 'object' ? extra : {}), Schema: [...schemas] } };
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
