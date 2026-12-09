import { Injectable } from '@spinajs/di';
import { sqlDialectOf } from '@spinajs/orm';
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
}
