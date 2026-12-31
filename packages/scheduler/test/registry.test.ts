import { expect } from 'chai';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { QueueJob, SystemTask } from '@spinajs/queue';
import {
  defineSchedule,
  SCHEDULER_CONFIGURATION_SCHEMA,
  ScheduledTask,
  ScheduleNotFound,
  ScheduleOptions,
  ScheduleRegistry,
  ScheduleValidationError,
  undefineSchedule,
} from '../src/index.js';
import shippedConfig from '../src/config/scheduler.js';
import { applySchedulerSchema, shippedSchedulerConfig } from './support/config.js';
import { bootTestEnv } from './support/env.js';

chai.use(chaiAsPromised);

class Nightly extends ScheduledTask {}
@SystemTask('test job of an emit schedule')
class SendReport extends QueueJob {
  public execute() {
    return Promise.resolve();
  }
}

function declareJob(...decorators: Array<(target: typeof ScheduledTask) => void>): typeof ScheduledTask {
  class Job extends ScheduledTask {}
  for (const decorate of decorators) decorate(Job);
  return Job;
}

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

  describe('two classes with one name', () => {
    const boot = async (a: typeof ScheduledTask, b: typeof ScheduledTask, options: ScheduleOptions = {}, schedules: object[] = []) => {
      defineSchedule(a, 'job-a', { manual: true, ...options });
      defineSchedule(b, 'job-b', { manual: true, ...options });
      await bootTestEnv({ scheduler: { schedules } });
      return DI.resolve(ScheduleRegistry);
    };
    const refusal =
      "schedules 'job-a' and 'job-b': their two classes have one name, Job, and the container would run one task for both; rename one of the two classes";

    afterEach(() => {
      undefineSchedule('job-a');
      undefineSchedule('job-b');
    });

    it('refuses them when the container would share one task', async () => {
      await expect(boot(declareJob(), declareJob())).to.be.rejectedWith(ScheduleValidationError, refusal);
    });

    it('refuses them when one is registered, whatever its lifetime', async () => {
      const registered = declareJob(NewInstance(), Injectable());
      try {
        await expect(boot(registered, declareJob(NewInstance()))).to.be.rejectedWith(ScheduleValidationError, refusal);
      } finally {
        DI.unregister(registered);
      }
    });

    it('refuses them when the class of an emit schedule is registered and served to the other schedule', async () => {
      const registered = declareJob(Injectable());
      try {
        defineSchedule(registered, 'job-emit', { manual: true, emit: SendReport });
        await expect(boot(declareJob(), Nightly)).to.be.rejectedWith(
          ScheduleValidationError,
          "schedules 'job-a' and 'job-emit': their two classes have one name, Job",
        );
      } finally {
        undefineSchedule('job-emit');
        DI.unregister(registered);
      }
    });

    for (const [title, a, b] of [
      ['two @NewInstance() classes', declareJob(NewInstance()), declareJob(NewInstance())],
      ['a plain class before a @NewInstance() class', declareJob(), declareJob(NewInstance())],
      ['a @NewInstance() class before a plain class', declareJob(NewInstance()), declareJob()],
      ['two classes without a name', class extends ScheduledTask {}, class extends ScheduledTask {}],
    ] as const) {
      it(`accepts ${title}: each schedule runs its own`, async () => {
        const registry = await boot(a, b);
        expect(await DI.resolve(registry.get('job-a').task)).to.be.instanceOf(a);
        expect(await DI.resolve(registry.get('job-b').task)).to.be.instanceOf(b);
      });
    }

    it('accepts them in emit mode, where no task runs', async () => {
      const registry = await boot(declareJob(), declareJob(), { emit: SendReport });
      expect(registry.get('job-b').emit).to.eq(SendReport);
    });

    it('accepts them when the configuration moves one schedule to another task', async () => {
      const a = declareJob();
      const registry = await boot(a, declareJob(), {}, [{ name: 'job-b', task: 'Nightly' }]);
      expect([registry.get('job-a').task, registry.get('job-b').task]).to.deep.eq([a, Nightly]);
    });
  });

  it('takes the scheduler defaults from the schema', async () => {
    await bootTestEnv();
    const { ok, value } = await applySchedulerSchema({});
    expect(ok).to.eq(true);
    const { http, ...defaults } = value;
    expect(defaults).to.deep.eq(shippedSchedulerConfig());
    expect(http).to.deep.eq({ runWaitTimeout: 30_000, sse: { heartbeat: 15_000 } });
    expect(shippedConfig.system.dirs.schedules).to.deep.eq([]);
    expect(SCHEDULER_CONFIGURATION_SCHEMA.$id).to.be.a('string');
    expect(SCHEDULER_CONFIGURATION_SCHEMA.$configurationModule).to.eq('scheduler');
  });
});
