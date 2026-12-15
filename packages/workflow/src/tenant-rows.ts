import { InvalidArgument } from '@spinajs/exceptions';

import { WorkflowEventModel } from './models/WorkflowEventModel.js';
import { WorkflowInstanceModel } from './models/WorkflowInstanceModel.js';
import { WorkflowStepModel } from './models/WorkflowStepModel.js';

const PAGE = 500;

/**
 * Deletes the workflow instances of `tenant`, running ones included, with their steps and events; answers the instances
 * it removed. The children go before their instance, so a retry after a crash finds the instance again.
 */
export async function deleteWorkflowTenantRows(tenant: string): Promise<number> {
  if (tenant === '') throw new InvalidArgument('workflow: the instances of no tenant are not deleted by tenant', 'tenant');
  let removed = 0;
  // spinajs-orm-ignore ORM102: deliberate paging, one query per PAGE instances
  for (;;) {
    const ids = (await WorkflowInstanceModel.where('Tenant', tenant).orderBy('Id').take(PAGE)).map((row) => row.Id);
    if (ids.length === 0) return removed;
    await WorkflowEventModel.destroy().whereIn('InstanceId', ids);
    await WorkflowStepModel.destroy().whereIn('InstanceId', ids);
    await WorkflowInstanceModel.destroy().whereIn('Id', ids);
    removed += ids.length;
  }
}
