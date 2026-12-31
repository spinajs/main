import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';

import { WorkflowConnection } from './connection.js';
import { WorkflowEventModel } from './models/WorkflowEventModel.js';
import { WorkflowInstanceModel } from './models/WorkflowInstanceModel.js';
import { WorkflowStepModel } from './models/WorkflowStepModel.js';

const PAGE = 500;

@Singleton()
@Injectable()
export class WorkflowTenantRows {
  @Autoinject(WorkflowConnection)
  protected Connection: WorkflowConnection;

  /**
   * Deletes the workflow instances of `tenant`, running ones included, with their steps and events; answers the instances
   * it removed. The instance goes first, in the page's transaction: its row lock waits for a fenced write or a signal in
   * flight and turns away a later one, so no step or event of it is written after its children went.
   */
  public async purge(tenant: string): Promise<number> {
    if (tenant === '') throw new InvalidArgument('workflow: the instances of no tenant are not deleted by tenant', 'tenant');
    let removed = 0;
    // spinajs-orm-ignore ORM102: deliberate paging, one transaction per PAGE instances, in sequence
    for (;;) {
      // a replica may still list ids the previous page deleted
      const ids = (await WorkflowInstanceModel.where('Tenant', tenant).onPrimary().orderBy('Id').take(PAGE)).map((row) => row.Id);
      if (ids.length === 0) return removed;
      await this.Connection.scoped.transaction(async () => {
        await WorkflowInstanceModel.destroy().whereIn('Id', ids);
        await WorkflowEventModel.destroy().whereIn('InstanceId', ids);
        await WorkflowStepModel.destroy().whereIn('InstanceId', ids);
      });
      removed += ids.length;
    }
  }
}
