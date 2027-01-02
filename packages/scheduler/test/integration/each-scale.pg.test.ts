import { performance } from 'node:perf_hooks';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { defineSchedule, RunModel, ScheduleModel, Scheduler, ScheduledTask, undefineSchedule } from '../../src/index.js';
import { resetTestTenancy, testTenancy } from '../support/tenancy.js';
import { bootRealDb, REAL_DB_TARGETS } from './real-db.js';

const TENANTS = 10_000;
const DUE = Date.parse('2026-01-05T09:59:00Z');
const postgres = REAL_DB_TARGETS.find((t) => t.name === 'postgres');

class Nightly extends ScheduledTask {
  public execute() {
    return Promise.resolve(null);
  }
}

async function elapsed(work: () => PromiseLike<unknown>): Promise<number> {
  const start = performance.now();
  await work();
  return Math.round(performance.now() - start);
}

const instances = async (): Promise<number> => Number(await ScheduleModel.count((b) => b.where('Name', 'scale-each')));

// measures, does not gate on times: SPINAJS_TEST_SCALE=1 and a PostgreSQL target
(postgres?.enabled && process.env.SPINAJS_TEST_SCALE === '1' ? describe : describe.skip)(
  '10,000 tenant instances on PostgreSQL (measurement)',
  function () {
    this.timeout(30 * 60_000);

    before(async () => {
      testTenancy.tenants = Array.from({ length: TENANTS }, (_, i) => `t${i}`);
      defineSchedule(Nightly, 'scale-each', { cron: '0 3 * * *', tenancy: 'each' });
      if (postgres) await bootRealDb(postgres, { tenancy: { reconcileInterval: 1000, concurrency: 10 } });
    });

    after(() => {
      resetTestTenancy();
      undefineSchedule('scale-each');
    });

    it('creates the instances, reads the due ones and starts the first runs', async () => {
      const s = await DI.resolve(Scheduler, [{ replicaId: 'scale', autoStart: false }]);
      let passes = 0;
      const reconcileMs = await elapsed(async () => {
        while ((await instances()) < TENANTS) {
          await s.tickOnce();
          passes += 1;
        }
      });

      await ScheduleModel.update({ NextRunAt: DUE }).where('Name', 'scale-each');
      const dueQueryMs = await elapsed(() =>
        ScheduleModel.where('Paused', false)
          .where('Orphaned', false)
          .whereNotNull('NextRunAt')
          .where('NextRunAt', '<=', DUE + 60_000),
      );
      const busyTickMs = await elapsed(() => s.tickOnce());
      const started = Number(await RunModel.count((b) => b.where('Schedule', 'scale-each')));
      await s.idle();
      const nextTickMs = await elapsed(() => s.tickOnce());
      await s.idle();

      process.stdout.write(
        `${JSON.stringify({ tenants: TENANTS, reconcilePasses: passes, reconcileMs, dueQueryMs, busyTickMs, started, nextTickMs })}\n`,
      );
      expect(await instances()).to.eq(TENANTS);
      // the task ends at once, so slots free while the tick still walks the due rows: ten at a time, not ten per tick
      expect(started).to.be.at.least(10);
    });
  },
);
