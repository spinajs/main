import { AuthzConfigError } from '@spinajs/authz';
import { AuthzCliBase } from '@spinajs/authz/cli';
import { Orm } from '@spinajs/orm';
import type { ModelBase, OrmDriver } from '@spinajs/orm';

import { checkOneTypePerTable } from '../ancestors/one-type-per-table.js';
import { driverOf } from '../ids.js';
import { recordDriver, requireConnection } from '../records.js';
import { checkTableParents, classesOf, nameOf } from '../registry.js';

/**
 * The ORM is resolved when the command runs (the Cli boots only the command); the boot fails while a migration is pending
 * (run migrate-up first). Tests set `Orm`.
 *
 * A command file imports no module that declares a model: discovery imports every command file on every spinajs run, and
 * migrate-up then checks a table for each registered model. A command imports what it runs on in `records()`, which
 * `prepare()` awaits before it boots the ORM: the ORM knows only the models registered when it was resolved.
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
  protected async driverFor(type: string): Promise<OrmDriver> {
    const { AncestorRecord } = await import('./ancestors.js');
    const cls = classesOf(type)[0];
    if (!cls) return recordDriver(AncestorRecord);
    return requireConnection(AncestorRecord, driverOf(cls), `authz:ancestors: ${nameOf(cls)} (resource '${type}')`);
  }

  /** The records this command runs on, imported here and not in the command file (see the class comment). */
  protected records(): Promise<ReadonlyArray<typeof ModelBase>> {
    return Promise.resolve([]);
  }

  protected async prepare(): Promise<void> {
    const records = await this.records();
    const orm = await this.orm();
    // An Orm resolved earlier in this process (a CLI hook, an earlier command) gave these records no static methods.
    const unknown = records.filter((r) => !orm.Models.some((m) => m.type === r));
    if (unknown.length > 0) throw new AuthzConfigError(`${unknown.map((r) => r.name).join(', ')}: the Orm was resolved before this command imported them, so it cannot read them; import '@spinajs/authz-orm' in the app, or run the command in a process of its own`);
    checkOneTypePerTable();
    checkTableParents();
  }
}
