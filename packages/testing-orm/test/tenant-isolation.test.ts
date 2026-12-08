import 'mocha';
import { AssertionError } from 'node:assert';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument } from '@spinajs/exceptions';
import type { Orm } from '@spinajs/orm';

import { tenantIsolation } from '../src/tenancy/index.js';
import type { TenantIsolationOptions } from '../src/tenancy/index.js';
import { ISOLATED, RefuseCountsForTest, confineDroppingConditionsFor, confineSelectsFor, isoRows, withIsolationApp } from './support/isolation.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const base = (orm: Orm): TenantIsolationOptions => ({ orm, tenants: ['t1', 't2'], models: ISOLATED, rows: isoRows, numRuns: 5, seed: 1 });

const failureOf = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => undefined,
    (err: unknown) => err,
  );

describe('tenantIsolation()', function () {
  this.timeout(120_000);

  describe('options', () => {
    it('refuses a model that is not a model class, a column the model does not declare, and one tenant twice', async () => {
      await withIsolationApp([], async (orm) => {
        await expect(tenantIsolation({ ...base(orm), models: [{ model: {}, table: 'x', column: 'tenant_id' }] })).to.be.rejectedWith(InvalidArgument, 'is not a model class');
        await expect(tenantIsolation({ ...base(orm), models: [{ ...ISOLATED[0], column: 'tenant' }] })).to.be.rejectedWith(InvalidArgument, "column 'tenant' is not a column of IsoParent");
        await expect(tenantIsolation({ ...base(orm), models: [{ ...ISOLATED[0], table: 'iso_child' }] })).to.be.rejectedWith(InvalidArgument, "table 'iso_child' is not the table of IsoParent");
        await expect(tenantIsolation({ ...base(orm), tenants: ['t1', 't1'] })).to.be.rejectedWith(InvalidArgument, 'two different tenants');
        await expect(tenantIsolation({ ...base(orm), numRuns: 0 })).to.be.rejectedWith(InvalidArgument, 'numRuns must be a positive integer');
      });
    });
  });

  describe('finds leaks', () => {
    it('fails with the replay seed when nothing confines the statements', async () => {
      const err = await withIsolationApp([], (orm) => failureOf(tenantIsolation({ ...base(orm), operations: ['select-by-key'], numRuns: 10 })));
      expect(err).to.be.instanceOf(AssertionError);
      expect(String((err as Error).message))
        .to.match(/select-by-key in t1 returned rows of t2: iso_(parent|child) #\d+/)
        .and.to.contain('replay with { seed: 1 }');
    });

    it('replays the same failure from its seed', async () => {
      const once = () => withIsolationApp([], (orm) => failureOf(tenantIsolation({ ...base(orm), operations: ['select-in'], seed: 7 })));
      const first = await once();
      const second = await once();
      expect(first).to.be.instanceOf(AssertionError);
      expect((first as Error).message).to.contain('replay with { seed: 7 }').and.to.eq((second as Error).message);
    });

    it('finds a leak through a populated relation when only the top-level select is confined', async () => {
      // Selects of IsoChild are not confined: a planted link puts a child of t2 under a parent of t1.
      const err = await withIsolationApp([confineSelectsFor(['IsoParent'])], (orm) => failureOf(tenantIsolation({ ...base(orm), operations: ['populate'], numRuns: 40 })));
      expect(err).to.be.instanceOf(AssertionError);
      expect((err as Error).message).to.match(/populate in t1 returned rows of t2: iso_child #\d+/);
    });

    it('finds a write that changes a row of the other tenant', async () => {
      const err = await withIsolationApp([confineSelectsFor(['IsoParent', 'IsoChild'])], (orm) => failureOf(tenantIsolation({ ...base(orm), operations: ['update'], numRuns: 10 })));
      expect(err).to.be.instanceOf(AssertionError);
      expect((err as Error).message).to.match(/update in t1 changed rows of t2: iso_(parent|child) #\d+/);
    });

    it("finds a key lookup that returns every row of the tenant instead of the rows its keys name", async () => {
      const err = await withIsolationApp([confineDroppingConditionsFor(['IsoParent', 'IsoChild'])], (orm) => failureOf(tenantIsolation({ ...base(orm), operations: ['select-in'], numRuns: 20 })));
      expect(err).to.be.instanceOf(AssertionError);
      expect((err as Error).message).to.match(/select-in in t1 returned iso_(parent|child) keys \[[\d, ]*\], expected exactly its own \[[\d, ]*\]/);
    });
  });

  describe('passes', () => {
    it('passes when every select is confined, and reports the kinds that threw', async () => {
      const report = await withIsolationApp([confineSelectsFor(['IsoParent', 'IsoChild']), RefuseCountsForTest], (orm) =>
        tenantIsolation({ ...base(orm), operations: ['select-by-key', 'select-in', 'select-or', 'first', 'count', 'populate', 'model-less-select'], numRuns: 15 }),
      );
      expect(report.runs).to.eq(15);
      expect([...report.refused.keys()]).to.deep.eq(['count']);
      expect(report.refused.get('count')).to.eq('NotSupported: count refused for the test');
    });

    it('passes over populates and joins when the joined table is confined too', async () => {
      const report = await withIsolationApp([confineSelectsFor(['IsoParent', 'IsoChild'])], (orm) =>
        tenantIsolation({ ...base(orm), operations: ['populate', 'populate-nested', 'join'], numRuns: 40, seed: 3 }),
      );
      expect([...report.refused.keys()]).to.deep.eq([]);
    });

    it('runs every operation through within()', async () => {
      let calls = 0;
      await withIsolationApp([confineSelectsFor(['IsoParent', 'IsoChild'])], (orm) =>
        tenantIsolation({
          ...base(orm),
          operations: ['select-by-key'],
          numRuns: 3,
          within: async (run) => {
            calls++;
            return run();
          },
        }),
      );
      expect(calls).to.be.greaterThan(2);
    });
  });
});
