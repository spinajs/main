import { DI } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import type { IDriverOptions, OrmDriver } from '@spinajs/orm';

/**
 * What only a database engine knows about giving a tenant a connection of its own. An engine package registers its
 * implementation with `@Injectable(TenantPlacementDriver)`; of those that support a connection, the last one registered
 * is used.
 */
export abstract class TenantPlacementDriver {
  public abstract supports(base: OrmDriver): boolean;

  /** The schemas `base` reads, in lookup order. Throws `NotSupported` when `base` cannot get a second connection. */
  public abstract sharedSchemas(base: OrmDriver): string[];

  /** `options` for a connection that reads `schemas`, in that order. */
  public abstract withSchemas(options: IDriverOptions, schemas: readonly string[]): IDriverOptions;

  /** `base` is the name of the connection to ask. */
  public abstract schemaExists(base: string, schema: string): Promise<boolean>;

  /** The names of the tables of `schema`, asked on the connection named `base`. */
  public abstract tablesIn(base: string, schema: string): Promise<ReadonlySet<string>>;
}

export function placementDriverOf(base: OrmDriver): TenantPlacementDriver {
  const registered: unknown = DI.resolve(Array.ofType(TenantPlacementDriver));
  const all: unknown[] = Array.isArray(registered) ? registered : [];
  const found = all
    .filter((driver): driver is TenantPlacementDriver => driver instanceof TenantPlacementDriver)
    .reverse()
    .find((driver) => driver.supports(base));
  if (found === undefined) {
    throw new NotSupported(
      `tenancy-orm: no placement driver supports connection ${base.Options.Name}, which uses ${String(base.Options.Driver)}; schema isolation needs the tenancy-orm package of that database, imported before the Orm resolves (TEN006)`,
    );
  }
  return found;
}
