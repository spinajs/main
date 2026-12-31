import { AsyncService, DI, Injectable, Singleton } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Orm, ormConnection, type OrmDriver } from '@spinajs/orm';
import { WORKFLOW_CONNECTION } from './workflow-config.js';

/** The ORM connection of the workflow tables. */
@Singleton()
@Injectable()
export class WorkflowConnection extends AsyncService {
  public Orm: Orm;

  /** The root's Orm, not an injected one: an Orm booted in an isolating child takes over the models of the whole process. */
  public async resolve(): Promise<void> {
    this.Orm = await DI.resolve(Orm);
    await super.resolve();
  }

  /** For claims, heartbeats and releases: their rows belong to no tenant. */
  public get root(): OrmDriver {
    const driver = this.Orm.Connections.get(WORKFLOW_CONNECTION);
    if (!driver) throw new InvalidOperation(`workflow: ORM connection '${WORKFLOW_CONNECTION}' not found; map it with db.Aliases.workflow`);
    return driver;
  }

  /**
   * The connection as the calling scope sees it: under a connection router (schema mode), inside a tenant, the
   * tenant's connection, so a transaction opened on it is the one the models in it join.
   */
  public get scoped(): OrmDriver {
    return ormConnection(WORKFLOW_CONNECTION);
  }
}
