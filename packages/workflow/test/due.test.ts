import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { RowLease } from '@spinajs/durable';
import type { ICompilerOutput } from '@spinajs/orm';
import { Workflow, WorkflowDefinition, WorkflowRegistry } from '../src/index.js';
import { WorkflowConnection } from '../src/connection.js';
import { DueInstances } from '../src/due.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { T0 } from './support/rows.js';

@Workflow('due-noop')
export class DueNoop extends WorkflowDefinition<null, void> {
  public run(): Promise<void> {
    return Promise.resolve();
  }
}

describe('DueInstances', () => {
  after(disposeTestEnv);

  it("correlates the signalled-wait EXISTS with the outer instance row, and a '*' wait's key range with its event", async () => {
    await bootTestEnv();
    const registry = await DI.resolve(WorkflowRegistry);
    const due = await DI.resolve(DueInstances, [new RowLease((await DI.resolve(WorkflowConnection)).root), 60_000]);
    const { expression, bindings } = due.signalled(T0, [registry.find('due-noop', 1)!], 3).toDB() as ICompilerOutput;
    expect(expression).to.contain(
      'AND ( EXISTS ( SELECT * FROM `__workflow_event` WHERE `State` = ? AND `__workflow_event`.`InstanceId` = `__workflow`.`Id` AND `__workflow_event`.`Name` = `__workflow`.`WaitingFor` ) ' +
        'OR ( `WaitingFor` = ? AND EXISTS ( SELECT * FROM `__workflow_event` WHERE `State` = ? AND `__workflow_event`.`InstanceId` = `__workflow`.`Id` ' +
        'AND EXISTS ( SELECT * FROM `__workflow_step` WHERE `__workflow_step`.`InstanceId` = `__workflow`.`Id` AND `Kind` = ? AND `Status` = ? ' +
        'AND `__workflow_step`.`Key` >= ? || `__workflow_event`.`Name` || ? AND `__workflow_step`.`Key` < ? || `__workflow_event`.`Name` || ? ) ) ) ) AND `Tenant` IS NULL ORDER BY `UpdatedAt` ASC LIMIT ?',
    );
    expect(bindings).to.deep.equal(['waiting', T0, 'due-noop', 1, 'pending', '*', 'pending', 'wait', 'pending', 'wait:', '#', 'wait:', '$', 3]);
  });
});
