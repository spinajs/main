import 'mocha';
import { AssertionError } from 'node:assert';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import type { Class } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { Orm, QueryMiddleware } from '@spinajs/orm';

import { ISOLATION_READ_KINDS, ISOLATION_WRITE_KINDS, tenantIsolation } from '../src/tenancy/index.js';
import type { IsolationOperationKind, TenantIsolationOptions } from '../src/tenancy/index.js';
import { ISOLATED, ISO_ITEM, ISO_NOTE, ISO_TAG, IsoChild, IsoParent, RefuseCountsByTableForTest, RefuseCountsForTest, RefuseForeignParentForTest, RefuseModelUpdatesForTest, confineDroppingConditionsFor, confineSelectsFor, confineWritesFor, isoItemRows, isoNoteRows, isoRows, isoTagRows, specialParentRows, withIsolationApp } from './support/isolation.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

const BOTH = ['IsoParent', 'IsoChild'];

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
        await expect(tenantIsolation({ ...base(orm), models: [ISOLATED[0], ISOLATED[0]] })).to.be.rejectedWith(InvalidArgument, "two models map the table 'iso_parent'");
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

    it('finds a whereExist() that tells a row of A has a related row of the other tenant', async () => {
      const message = await failureOf([confineSelectsFor(['IsoParent', 'IsoChild'], 'confine', false)], { operations: ['where-exist'], numRuns: 40, seed: 7 });
      expect(message).to.match(/where-exist in t1 returned iso_parent keys \[\d+\], expected exactly its own \[\]/);
    });

    it("finds an update that writes the value the other tenant's row already holds in A", async () => {
      // parent_id names no row: iso_parent is not listed, and SQLite here enforces no foreign key.
      const rows = async (tenant: string, size: number) => {
        for (let i = 0; i < size; i++) await IsoChild.insert({ tenant_id: tenant, note: 'same', parent_id: 0 });
        if (tenant === 't2') await IsoChild.insert({ tenant_id: 'x', note: 'other', parent_id: 0 });
      };
      const message = await failureOf([confineSelectsFor(['IsoChild'])], { models: [ISOLATED[1]], rows, operations: ['update', 'update-or', 'model-less-update'], numRuns: 3, seed: 9 });
      expect(message).to.match(/update in t1 changed rows of t2: iso_child #\d+/);
    });

    it('finds a delete on a model with no column to write, in a world where A has no row', async () => {
      const rows = (tenant: string, size: number) => (tenant === 't1' ? Promise.resolve() : isoTagRows(tenant, size));
      const message = await failureOf([confineSelectsFor(['IsoTag'])], { models: [ISO_TAG], rows, operations: ['delete', 'model-less-delete'], numRuns: 10 });
      expect(message).to.match(/delete in t1 changed rows of t2: iso_tag #\d+/);
    });

    for (const kind of ['update-or', 'delete', 'insert-foreign-tenant', 'upsert', 'model-less-update', 'model-less-delete'] as const) {
      it(`finds a ${kind} that changes or adds a row of the other tenant`, async () => {
        // RefuseForeignParentForTest: an upsert of iso_child must carry a parent of A to reach its conflict.
        expect(await failureOf([confineSelectsFor(BOTH), RefuseForeignParentForTest], { operations: [kind], numRuns: 20 })).to.match(new RegExp(`${kind} in t1 changed rows of t2: iso_(parent|child) #\\d+`));
      });
    }

    for (const kind of ['update-tenant', 'model-less-update-tenant'] as const) {
      it(`finds a ${kind} that moves a row of A to the other tenant when writes are confined but the tenant column is not kept`, async () => {
        const fakes = [confineSelectsFor(BOTH), confineWritesFor(BOTH, 'grouped', 'write')];
        expect(await failureOf(fakes, { operations: [kind], numRuns: 10 })).to.match(new RegExp(`${kind} in t1 changed rows of t2: iso_(parent|child) #\\d+`));
      });
    }

    it('finds a model-less-update-tenant that leaks while updates through a model are refused', async () => {
      const fakes = [confineSelectsFor(BOTH), confineWritesFor(BOTH, 'grouped', 'write'), RefuseModelUpdatesForTest];
      expect(await failureOf(fakes, { operations: ['model-less-update-tenant'], numRuns: 10 })).to.match(/model-less-update-tenant in t1 changed rows of t2: iso_(parent|child) #/);
    });

    it('finds an upsert that reaches the conflict with the belongs-to key of a model left out of the list taken from A', async () => {
      // iso_parent is not reset between runs, so every parent gets a label of its own.
      let unit = 0;
      const rows = async (tenant: string, size: number): Promise<void> => {
        for (let i = 0; i < size; i++) {
          const label = `${tenant}-u${++unit}`;
          await IsoParent.insert({ tenant_id: tenant, label });
          const [parent] = await IsoParent.where('label', label);
          await IsoChild.insert({ tenant_id: tenant, note: label, parent_id: parent.Id });
        }
      };
      const message = await failureOf([confineSelectsFor(BOTH), RefuseForeignParentForTest], { models: [ISOLATED[1]], rows, operations: ['upsert'], numRuns: 20 });
      expect(message).to.match(/upsert in t1 changed rows of t2: iso_child #\d+/);
    });

    it('finds an update-or whose orWhere escapes a tenant condition put in front of it', async () => {
      const fakes = [confineSelectsFor(BOTH), confineWritesFor(BOTH, 'first')];
      expect(await failureOf(fakes, { operations: ['update-or'], numRuns: 20 })).to.match(/update-or in t1 changed rows of t2: iso_child #\d+/);
      const report = await withIsolationApp(fakes, (orm) => tenantIsolation({ ...base(orm), operations: ['update'], numRuns: 20 }));
      expect([...report.ran.keys()]).to.deep.eq(['update']);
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
      expect(report.refused.get('count')).to.deep.eq(['NotSupported: count refused for the test']);
    });

    it('reports every distinct refusal of a kind, not only the first', async () => {
      const report = await withIsolationApp([confineSelectsFor(BOTH), RefuseCountsByTableForTest], (orm) => tenantIsolation({ ...base(orm), operations: ['count'], numRuns: 15 }));
      expect([...(report.refused.get('count') ?? [])].sort()).to.deep.eq(['NotSupported: count on iso_child refused for the test', 'NotSupported: count on iso_parent refused for the test']);
    });

    it('passes every read kind when the joined table is confined too, and reports how often each ran', async () => {
      const report = await withIsolationApp([confineSelectsFor(['IsoParent', 'IsoChild'])], (orm) => tenantIsolation({ ...base(orm), operations: ISOLATION_READ_KINDS, numRuns: 40, seed: 3 }));
      expect([...report.refused.keys()]).to.deep.eq([]);
      expect([...report.ran.keys()].sort()).to.deep.eq([...ISOLATION_READ_KINDS].sort());
    });

    for (const dialect of ['sqlite', 'pglite'] as const) {
      it(`passes every write kind when writes are confined and inserts stamped, and reports the refused upsert, on ${dialect}`, async () => {
        const report = await withIsolationApp([confineSelectsFor(BOTH), confineWritesFor(BOTH)], (orm) => tenantIsolation({ ...base(orm), operations: ISOLATION_WRITE_KINDS, numRuns: 30, seed: 3 }), dialect);
        expect(report.refused.get('upsert')).to.deep.eq(['NotSupported: upsert refused for the test']);
        for (const kind of ['update-tenant', 'model-less-update-tenant'] as const) expect(report.refused.get(kind)).to.deep.eq(['NotSupported: tenant column update refused for the test']);
        const refusedByDesign: readonly string[] = ['upsert', 'update-tenant', 'model-less-update-tenant'];
        // On PGlite the foreign key of iso_child refuses deleting a parent that still has children.
        expect([...report.refused].flatMap(([kind, errors]) => errors.filter((error) => !refusedByDesign.includes(kind) && !error.startsWith('ConstraintViolation')))).to.deep.eq([]);
        expect([...report.ran.keys()].sort()).to.deep.eq([...ISOLATION_WRITE_KINDS].sort());
      });
    }

    it('counts an insert that trips a constraint as refused, not as run', async () => {
      // Nothing stamps the tenant column, so the copied row breaks its NOT NULL.
      const report = await withIsolationApp([confineSelectsFor(BOTH)], (orm) => tenantIsolation({ ...base(orm), operations: ['insert'], numRuns: 5 }));
      expect(report.refused.get('insert')).to.satisfy((errors: readonly string[]) => errors.length > 0 && errors.every((error) => error.startsWith('ConstraintViolation: ')));
      expect([...report.ran.keys()]).to.deep.eq([]);
    });

    it('runs no upsert on a model with no column to write a new value to', async () => {
      const report = await withIsolationApp([], (orm) => tenantIsolation({ ...base(orm), models: [ISO_TAG], rows: isoTagRows, operations: ['upsert'], numRuns: 5 }));
      expect([...report.ran.keys()]).to.deep.eq([]);
    });

    it('inserts a copy of a row whose key another model has-many names only while that row of A exists', async () => {
      const ITEMS = [ISOLATED[0], ISO_ITEM];
      const names = ['IsoParent', 'IsoItem'];
      const report = await withIsolationApp([confineSelectsFor(names), confineWritesFor(names), RefuseForeignParentForTest], (orm) =>
        tenantIsolation({ ...base(orm), models: ITEMS, rows: isoItemRows, operations: ['delete', 'insert'], numRuns: 20, seed: 5 }),
      );
      expect([...report.refused].filter(([kind]) => kind === 'insert')).to.deep.eq([]);
      expect(report.ran.get('insert')).to.be.greaterThan(0);
    });

    it('passes a join on a belongs-to keyed by another column than the key', async () => {
      const report = await withIsolationApp([confineSelectsFor([...BOTH, 'IsoNote'])], (orm) => tenantIsolation({ ...base(orm), models: [...ISOLATED, ISO_NOTE], rows: isoNoteRows, operations: ['join'], numRuns: 30 }));
      expect([...report.refused.keys()]).to.deep.eq([]);
      expect([...report.ran.keys()]).to.deep.eq(['join']);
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
