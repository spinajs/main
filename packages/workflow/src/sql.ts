import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Orm, ormConnection, type OrmDriver } from '@spinajs/orm';
import { WORKFLOW_CONNECTION } from './workflow-config.js';

export async function workflowDriver(): Promise<OrmDriver> {
  const driver = (await DI.resolve(Orm)).Connections.get(WORKFLOW_CONNECTION);
  if (!driver) throw new InvalidOperation(`workflow: ORM connection '${WORKFLOW_CONNECTION}' not found; map it with db.Aliases.workflow`);
  return driver;
}

/**
 * The workflow connection as the calling scope sees it: under a connection router (schema mode), inside a tenant,
 * the tenant's connection, so a transaction opened on it is the one the models in it join. Claims, heartbeats and
 * releases keep `workflowDriver()`: their rows belong to no tenant.
 */
export function scopedWorkflowDriver(): OrmDriver {
  return ormConnection(WORKFLOW_CONNECTION);
}
