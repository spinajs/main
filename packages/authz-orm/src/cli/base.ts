import { AuthzCliBase } from '@spinajs/authz/cli';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';

import { checkOneTypePerTable } from '../ancestors/one-type-per-table.js';
import { AncestorRecord } from '../ancestors/record.js';
import { driverOf } from '../ids.js';
import { recordDriver, requireConnection } from '../records.js';
import { checkTableParents, classesOf, nameOf } from '../registry.js';

/**
 * The ORM is resolved when the command runs (the Cli boots only the command); the boot fails while a migration is pending
 * (run migrate-up first). Tests set `Orm`.
 */
export abstract class AuthzOrmCliCommand extends AuthzCliBase {
  public Orm?: Orm;

  protected async orm(): Promise<Orm> {
    if (!this.Orm) {
      this.Orm = (await this.Container.resolve(Orm)) as Orm;
    }
    return this.Orm;
  }

  /** The connection of the type's first registered class, which must be the one authz_resource_ancestor is on; that one for a type without a class. */
  protected driverFor(type: string): OrmDriver {
    const cls = classesOf(type)[0];
    if (!cls) return recordDriver(AncestorRecord);
    return requireConnection(AncestorRecord, driverOf(cls), `authz:ancestors: ${nameOf(cls)} (resource '${type}')`);
  }

  protected async prepare(): Promise<void> {
    await this.orm();
    checkOneTypePerTable();
    checkTableParents();
  }
}
