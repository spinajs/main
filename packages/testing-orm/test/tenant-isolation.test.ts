import 'mocha';
import { AssertionError } from 'node:assert';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import type { Class } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { Orm, QueryMiddleware } from '@spinajs/orm';

import { tenantIsolation } from '../src/tenancy/index.js';
import type { IsolationOperationKind, TenantIsolationOptions } from '../src/tenancy/index.js';
import { ISOLATED, RefuseCountsForTest, confineDroppingConditionsFor, confineSelectsFor, isoRows, specialParentRows, withIsolationApp } from './support/isolation.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const READ_KINDS: readonly IsolationOperationKind[] = ['select-by-key', 'select-in', 'select-or', 'first', 'count', 'populate', 'populate-nested', 'where-exist', 'join', 'model-less-select'];

const base = (orm: Orm): TenantIsolationOptions => ({ orm, tenants: ['t1', 't2'], models: ISOLATED, rows: isoRows, numRuns: 5, seed: 1 });

async function failureOf(middlewares: ReadonlyArray<Class<QueryMiddleware>>, options: Partial<TenantIsolationOptions>): Promise<string> {
  const err = await withIsolationApp(middlewares, (orm) => tenantIsolation({ ...base(orm), ...options }).then(() => undefined, (e: unknown) => e));
  if (!(err instanceof AssertionError)) throw new Error(`expected an AssertionError, got ${String(err)}`);
  return err.message;
}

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

    it('fails when rows() writes no row of the second tenant under the tenant column', async () => {
      const message = await failureOf([], { rows: (tenant, size) => isoRows(`x-${tenant}`, size) });
      expect(message).to.contain("wrote no row of iso_parent whose tenant_id is 't2'");
    });
  });

  describe('finds leaks', () => {
    it('fails with the replay seed when nothing confines the statements', async () => {
      const message = await failureOf([], { operations: ['select-by-key'], numRuns: 10 });
      expect(message)
        .to.match(/select-by-key in t1 returned rows of t2: iso_(parent|child) #\d+/)
        .and.to.contain('replay with { seed: 1 }');
    });

    it('replays the same failure from its seed', async () => {
      const once = () => failureOf([], { operations: ['select-in'], seed: 7 });
      const first = await once();
      expect(first).to.contain('replay with { seed: 7 }').and.to.eq(await once());
    });

    it('finds a leak through a populated relation when only the top-level select is confined', async () => {
      // Selects of IsoChild are not confined: a planted link puts a child of t2 under a parent of t1.
      expect(await failureOf([confineSelectsFor(['IsoParent'])], { operations: ['populate'], numRuns: 40, seed: 2 })).to.match(/populate in t1 returned rows of t2: iso_child #\d+/);
    });

    it('finds a write that changes a row of the other tenant', async () => {
      const message = await failureOf([confineSelectsFor(['IsoParent', 'IsoChild'])], { operations: ['update'], numRuns: 10 });
      expect(message).to.match(/update in t1 changed rows of t2: iso_(parent|child) #\d+/);
    });

    it('finds a key lookup that returns every row of the tenant instead of the rows its keys name', async () => {
      const message = await failureOf([confineDroppingConditionsFor(['IsoParent', 'IsoChild'])], { operations: ['select-in'], numRuns: 20 });
      expect(message).to.match(/select-in in t1 returned iso_(parent|child) keys \[[\d, ]*\], expected exactly its own \[[\d, ]*\]/);
    });

    it('finds a row of the other tenant hydrated as a class of a discrimination map', async () => {
      const message = await failureOf([], { models: [ISOLATED[0]], rows: specialParentRows, operations: ['select-by-key'] });
      expect(message).to.match(/select-by-key in t1 returned rows of t2: iso_parent #\d+/);
    });

    it('finds a left join that reads the other tenant when the inner join after it is refused', async () => {
      const message = await failureOf([confineSelectsFor(['IsoParent', 'IsoChild'], 'refuse-inner')], { operations: ['join'], numRuns: 40, seed: 6 });
      expect(message).to.match(/join in t1 returned rows of t2: iso_parent joined to iso_child #\d+/);
    });

    // Seeds whose first failing run comes early: fast-check shrinks from there, and every shrink step rebuilds a world.
    const weakest: ReadonlyArray<[IsolationOperationKind, ReadonlyArray<Class<QueryMiddleware>>, number?]> = [
      ['select-or', []],
      ['first', []],
      ['count', []],
      ['where-exist', []],
      ['model-less-select', []],
      ['populate-nested', [confineSelectsFor(['IsoParent'])], 7],
      ['join', [confineSelectsFor(['IsoParent', 'IsoChild'], 'leave')], 8],
    ];
    for (const [kind, middlewares, seed = 1] of weakest) {
      it(`finds a leak in ${kind}`, async () => {
        expect(await failureOf(middlewares, { operations: [kind], numRuns: 40, seed })).to.contain(`${kind} in t1 `);
      });
    }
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

    it('passes every read kind when the joined table is confined too, and reports how often each ran', async () => {
      const report = await withIsolationApp([confineSelectsFor(['IsoParent', 'IsoChild'])], (orm) => tenantIsolation({ ...base(orm), operations: READ_KINDS, numRuns: 40, seed: 3 }));
      expect([...report.refused.keys()]).to.deep.eq([]);
      expect([...report.ran.keys()].sort()).to.deep.eq([...READ_KINDS].sort());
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
