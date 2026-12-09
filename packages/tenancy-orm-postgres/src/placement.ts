import { DI, Injectable } from '@spinajs/di';
import { ORM_CONNECTION, OrmException, sqlDialectOf } from '@spinajs/orm';
import type { IDriverOptions, OrmDriver, SelectQueryBuilder } from '@spinajs/orm';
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
    const found = await namespaceOf(connection(base), schema).take(1);
    return rows(found).length > 0;
  }

  public async tablesIn(base: string, schema: string): Promise<ReadonlySet<string>> {
    const db = connection(base);
    const found = await db.select().from('pg_class').columns(['relname']).whereIn('relnamespace', namespaceOf(db, schema));
    return new Set(rows(found).flatMap((row) => (typeof row.relname === 'string' ? [row.relname] : [])));
  }
}

// Unqualified on purpose: the PostgreSQL driver refuses a schema qualifier, and pg_catalog is searched before every schema of the path.
function namespaceOf(db: OrmDriver, schema: string): SelectQueryBuilder {
  return db.select().from('pg_namespace').columns(['oid']).where('nspname', schema);
}

function connection(name: string): OrmDriver {
  const driver = DI.resolve(ORM_CONNECTION, [name]);
  if (!driver) throw new OrmException(`tenancy-orm-postgres: connection ${name} does not exist`);
  return driver;
}

function rows(result: unknown): Array<Record<string, unknown>> {
  return Array.isArray(result) ? result.filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object') : [];
}
