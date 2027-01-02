import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { authzStorage, rowFieldsOf, runWithPrincipal } from '@spinajs/authz';
import type { AccessPlan, AuthzService, Decision, Principal } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import type { ModelBase } from '@spinajs/orm';

import { AccessResource, PlanTermCompiler } from '../../src/index.js';
import { TestDb } from '../support/db.js';
import type { Dialect } from '../support/db.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { FlagTerm } from '../support/flag-term.js';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
const plan: AccessPlan = { kind: 'filter', permit: [{ op: 'test.flag', args: { flag: 'green' } }], deny: [] };

type Row = ModelBase & Record<string, unknown>;
type Q = Promise<Row[]> & {
  accessible(p: string): Q;
  withAccess(p: string[]): Q;
  withFields(p: string): Q;
  select(c: string): Q;
  groupBy(c: string): Q;
  sum(c: string, as: string): Q;
  selectCount(): Promise<number>;
  asRaw<T>(): Promise<T>;
};
type M = Omit<typeof ModelBase, 'query'> & { query(): Q };

describe('aggregate selects under per-row marks', function () {
  this.timeout(60000);
  let db: TestDb;
  let checkAll: sinon.SinonStub<Parameters<AuthzService['checkAll']>, ReturnType<AuthzService['checkAll']>>;
  const undo: (() => void)[] = [];

  before(async () => {
    db = await TestDb.open({ pglite: true });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    undo.push(testHost.registerInRoot(PlanTermCompiler, FlagTerm));
    const service = await (await testHost.domains()).service('root');
    sinon.stub(service, 'accessPlan').resolves(plan);
    checkAll = sinon.stub(service, 'checkAll').rejects(new Error('an aggregate row is no resource to decide on'));
  });

  afterEach(async () => {
    sinon.restore();
    for (const fn of undo.splice(0).reverse()) fn();
    DI.RootContainer.uncache(PlanTermCompiler);
    await testHost.resetRoot();
  });

  for (const dialect of ['sqlite', 'pglite'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let Task: M;

      beforeEach(async () => {
        await createAncestorTable(db, dialect);
        Task = (await db.define(
          {
            name: 'Task',
            columns: { flag: 'TEXT', hours: 'INTEGER' },
            rows: [
              { id: 't1', flag: 'green', hours: 1 },
              { id: 't2', flag: 'green', hours: 2 },
              { id: 't3', flag: 'red', hours: 4 },
            ],
            decorate: (c) => AccessResource('task')(c),
          },
          dialect,
        )) as M;
      });

      afterEach(async () => {
        await db.clear();
        await dropAncestorTable(db, dialect);
      });

      const as = <T>(fn: () => Promise<T>) => runWithPrincipal(alice, fn);
      const perRow = <T>(fn: () => Promise<T>) => as(() => authzStorage().run({ ...authzStorage().getStore(), AuthzRowFields: true }, async () => fn()));

      it("counts the rows of .accessible() under a fields: 'filter-rows' request", async () => {
        expect(await perRow(() => Task.query().accessible('task:read').selectCount())).to.equal(2);
      });

      it('counts under .withFields() and .withAccess()', async () => {
        expect(await as(() => Task.query().accessible('task:read').withFields('task:read').selectCount())).to.equal(2);
        expect(await as(() => Task.query().accessible('task:read').withAccess(['task:update']).selectCount())).to.equal(2);
      });

      it('answers the groups and the measures only', async () => {
        const rows = await perRow(() => Task.query().accessible('task:read').select('flag').groupBy('flag').sum('hours', 'total').asRaw<Record<string, unknown>[]>());
        expect(rows.map((r) => ({ ...r, total: Number(r.total) }))).to.deep.equal([{ flag: 'green', total: 3 }]);
      });

      it('gives a hydrated aggregate row an empty field set', async () => {
        const rows = await perRow(() => Task.query().accessible('task:read').withAccess(['task:update']).select('flag').groupBy('flag').sum('hours', 'hours'));
        expect(rows.map(rowFieldsOf)).to.deep.equal([[]]);
        expect(rows[0].$access).to.equal(undefined);
        expect(checkAll.callCount).to.equal(0);
      });

      it('keeps the marks of a select grouped by the primary key', async () => {
        checkAll.callsFake(async (_p, requests) => requests.map(() => ({ allowed: true, fields: { read: ['id', 'hours'], write: [] } }) as unknown as Decision));
        const rows = await perRow(() => Task.query().accessible('task:read').withAccess(['task:update']).select('id').groupBy('id').sum('hours', 'hours'));
        expect(rows.map((r) => [r.id, rowFieldsOf(r), r.$access]).sort()).to.deep.equal([
          ['t1', ['id', 'hours'], { 'task:update': true }],
          ['t2', ['id', 'hours'], { 'task:update': true }],
        ]);
      });
    });
  }
});
