import { expect } from 'chai';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import {
  defineSchedule,
  SCHEDULER_CONFIGURATION_SCHEMA,
  ScheduledTask,
  ScheduleNotFound,
  ScheduleRegistry,
  ScheduleValidationError,
  undefineSchedule,
} from '../src/index.js';
import shippedConfig from '../src/config/scheduler.js';
import { applySchedulerSchema } from './support/config.js';
import { bootTestEnv } from './support/env.js';

chai.use(chaiAsPromised);

class Nightly extends ScheduledTask {}

describe('ScheduleRegistry', () => {
  beforeEach(() => defineSchedule(Nightly, 'nightly', { cron: '0 2 * * *' }));
  afterEach(() => undefineSchedule('nightly'));

  it('merges decorators and config schedules', async () => {
    await bootTestEnv({
      scheduler: {
        schedules: [
          { name: 'nightly', cron: '0 3 * * *' },
          { name: 'nightly-copy', task: 'Nightly', every: '1h' },
        ],
      },
    });
    const registry = await DI.resolve(ScheduleRegistry);
    expect(registry.get('nightly').spec.expression).to.eq('0 3 * * *');
    expect(registry.get('nightly-copy').task).to.eq(Nightly);
    expect(registry.find('missing')).to.eq(undefined);
    expect(() => registry.get('missing')).to.throw(ScheduleNotFound);
  });

  it('fails the boot on an invalid schedule', async () => {
    await bootTestEnv({ scheduler: { schedules: [{ name: 'nightly', cron: 'garbage' }] } });
    await expect(DI.resolve(ScheduleRegistry)).to.be.rejectedWith(ScheduleValidationError);
  });

  it('ships values that satisfy the configuration schema', async () => {
    await bootTestEnv();
    const { ok } = await applySchedulerSchema(structuredClone(shippedConfig.scheduler));
    expect(ok).to.eq(true);
    expect(SCHEDULER_CONFIGURATION_SCHEMA.$id).to.be.a('string');
    expect(SCHEDULER_CONFIGURATION_SCHEMA.$configurationModule).to.eq('scheduler');
  });

  it('ships the schema defaults; scheduler.http is shipped by @spinajs/scheduler-http', async () => {
    await bootTestEnv();
    const { ok, value } = await applySchedulerSchema({});
    expect(ok).to.eq(true);
    const { http, ...defaults } = value;
    expect(shippedConfig.scheduler).to.deep.eq(defaults);
    expect(http).to.deep.eq({ runWaitTimeout: 30_000, sse: { heartbeat: 15_000 } });
    expect(shippedConfig.system.dirs.schedules).to.deep.eq([]);
  });
});
