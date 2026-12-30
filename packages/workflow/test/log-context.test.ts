import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log';

import { Workflow, WorkflowDefinition, type WorkflowContext } from '../src/index.js';
import { engine } from './support/engine.js';
import { bootTestEnv, disposeTestEnv } from './support/env.js';
import { recordLog, type LogRecorder } from './support/log.js';
import { seedInstance } from './support/rows.js';

@Workflow('log-lines', { version: 3 })
export class LogLines extends WorkflowDefinition<{ fail: boolean }, void> {
  public async run(ctx: WorkflowContext<{ fail: boolean }>): Promise<void> {
    ctx.log.info('run');
    await ctx.step('charge', () => DI.resolve(Log, ['log-lines-service']).info('service'), { compensate: async (_, c) => c.log.info('refund') });
    if (ctx.input.fail) ctx.fail('declined');
  }
}

describe('log lines of an activation', function () {
  // boots a database; generous for a loaded machine
  this.timeout(180_000);

  let recorders: LogRecorder[];

  beforeEach(async () => {
    await Log.clearLoggers();
    // the bootstrappers connect the ambient log context, as at an application boot
    await bootTestEnv({ bootstrap: true, workflow: { concurrency: 1 } });
    recorders = [recordLog(), recordLog('log-lines-service')];
  });
  after(async () => {
    await Log.clearLoggers();
    await disposeTestEnv();
  });

  it('carry the id, name and version of their own instance, also from a service a step calls and from a compensation', async () => {
    await seedInstance('i-1', { Workflow: 'log-lines', Version: 3, Input: { fail: false } });
    await seedInstance('i-2', { Workflow: 'log-lines', Version: 3, Input: { fail: true } });
    const eng = await engine();
    await eng.tick();
    await eng.tick();

    const lines = recorders.flatMap((r) => r.lines).map((l) => [l.message, l.instanceId, l.workflow, l.version]);
    expect(lines.sort()).to.deep.equal([
      ['refund', 'i-2', 'log-lines', 3],
      ['run', 'i-1', 'log-lines', 3],
      ['run', 'i-2', 'log-lines', 3],
      ['service', 'i-1', 'log-lines', 3],
      ['service', 'i-2', 'log-lines', 3],
    ]);
  });
});
