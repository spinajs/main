import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { AuthzConfigError, runWithPrincipal } from '@spinajs/authz';
import type { AccessPlan, Principal } from '@spinajs/authz';
import { testHost } from '@spinajs/authz-testing';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { QueryMiddleware, SelectQueryBuilder, queryOf } from '@spinajs/orm';
import type { ModelBase, QueryBuilder } from '@spinajs/orm';

import { AccessResource, PlanTermCompiler } from '../../src/index.js';
import { AccessListMiddleware } from '../../src/lists/middleware.js';
import type { AccessMarks } from '../../src/marker.js';
import { createAncestorTable, dropAncestorTable, insertLinks } from '../support/ancestors.js';
import { TestDb } from '../support/db.js';
import { FlagTerm } from '../support/flag-term.js';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
const green: AccessPlan = { kind: 'filter', permit: [{ op: 'test.flag', args: { flag: 'green' } }], deny: [] };

type Q = SelectQueryBuilder<ModelBase[]>;
type M = Omit<typeof ModelBase, 'query'> & { query(): Q };

const markMethods: Record<string, (q: Q) => Q> = {
  accessible: (q) => q.accessible('task:read'),
  unscoped: (q) => q.unscoped('export'),
  within: (q) => q.within({ type: 'task', id: 't1' }),
  withAccess: (q) => q.withAccess(['task:read']),
  withFields: (q) => q.withFields('task:read'),
};

/** A query middleware whose before hook runs `onBefore` with the builder it is given; what it returns is dropped. */
class HookMarks extends QueryMiddleware {
  constructor(public order: number, private readonly onBefore: (query: QueryBuilder) => unknown) {
    super();
  }

  public afterQueryCreation(): void {}

  public beforeQueryExecution(query: QueryBuilder): void {
    this.onBefore(query);
  }
}

const selectOf = (query: QueryBuilder | undefined): Q | undefined => (query instanceof SelectQueryBuilder ? query : undefined);
const outerOf = (query: QueryBuilder): Q | undefined => {
  const source = selectOf(query)?.CorrelationSource;
  return source === undefined ? undefined : selectOf(queryOf(source));
};

describe('the access list middleware is attached where a mark is set', function () {
  this.timeout(60000);
  let db: TestDb;
  let Task: M;
  let Plain: M;
  const undo: (() => void)[] = [];

  before(async () => {
    db = await TestDb.open({ postgres: false });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    undo.push(testHost.registerInRoot(PlanTermCompiler, FlagTerm));
    const service = await (await testHost.domains()).service('root');
    sinon.stub(service, 'accessPlan').resolves(green);
    await createAncestorTable(db, 'sqlite');
    // alice's plan lets her read the green tasks: t3 is the row a missing filter would return.
    Task = (await db.define({
      name: 'Task',
      columns: { flag: 'TEXT' },
      rows: [
        { id: 't1', flag: 'green' },
        { id: 't2', flag: 'green' },
        { id: 't3', flag: 'red' },
      ],
      decorate: (c) => AccessResource('task')(c),
    })) as M;
    Plain = (await db.define({
      name: 'Plain',
      columns: { task_id: 'TEXT' },
      rows: [
        { id: 'p1', task_id: 't1' },
        { id: 'p2', task_id: 't2' },
        { id: 'p3', task_id: 't3' },
      ],
    })) as M;
    await insertLinks(db.driver('sqlite'), ['task:t1>team:a@1', 'task:t2>team:b@1', 'task:t3>team:a@1']);
  });

  afterEach(async () => {
    testHost.config().unset(['process', 'env', 'APP_ENV']);
    sinon.restore();
    for (const fn of undo.splice(0).reverse()) fn();
    // Unregistering a query middleware leaves it in the resolved list every new builder takes.
    DI.uncache(Array.ofType(QueryMiddleware));
    await testHost.resetRoot();
    await db.clear();
    await dropAncestorTable(db, 'sqlite');
  });

  const env = (value: string) => testHost.config().set(['process', 'env', 'APP_ENV'], value);

  /** The ids alice read, or the error: a red run shows the rows that leaked. */
  async function outcome(query: PromiseLike<ModelBase[]>): Promise<unknown> {
    try {
      const rows = await runWithPrincipal(alice, async () => await query);
      return rows.map((r) => String((r as unknown as { id: unknown }).id)).sort();
    } catch (e) {
      return e;
    }
  }

  it('is not registered for every builder', () => {
    expect(DI.resolve(Array.ofType(QueryMiddleware)).some((m) => m instanceof AccessListMiddleware)).to.equal(false);
    expect(Task.query().checkMiddleware(AccessListMiddleware)).to.equal(false);
  });

  for (const [name, set] of Object.entries(markMethods)) {
    it(`.${name}() writes Context.authz and attaches the middleware`, () => {
      const marked = set(Task.query());

      expect(marked.Context.authz).to.not.equal(undefined);
      expect(marked.checkMiddleware(AccessListMiddleware)).to.equal(true);
    });
  }

  it('the attached middleware alone filters a marked query', async () => {
    expect(await outcome(Task.query().accessible('task:read'))).to.deep.equal(['t1', 't2']);
    expect(await outcome(Task.query().accessible('task:read').within({ type: 'team', id: 'a' }))).to.deep.equal(['t1']);
  });

  it('a list middleware subclass registered for every builder is the one the marks use: one plan, one filter', async () => {
    class MyList extends AccessListMiddleware {}
    undo.push(testHost.registerInRoot(QueryMiddleware, MyList));
    const query = Task.query().accessible('task:read');

    expect(query.QueryMiddlewares.filter((m) => m instanceof AccessListMiddleware).map((m) => m.constructor.name)).to.deep.equal(['MyList']);
    expect(await outcome(query)).to.deep.equal(['t1', 't2']);
  });

  it('two marks on one builder attach it once, and a clone keeps the marks and the middleware', () => {
    const lists = (q: Q) => q.QueryMiddlewares.filter((m) => m instanceof AccessListMiddleware).length;
    const marked = Task.query().within({ type: 'task', id: 't1' }).unscoped('export');
    const clone = marked.clone();

    expect(lists(marked)).to.equal(1);
    expect(lists(clone)).to.equal(1);
    expect(clone.Context.authz).to.deep.equal(marked.Context.authz);

    clone.within({ type: 'task', id: 't2' });

    expect(lists(clone)).to.equal(1);
  });

  // Without the check, `accessible` would read t3 and `within` would read t2.
  const handMarks: Record<string, AccessMarks> = {
    accessible: { accessible: 'task:read' },
    within: { within: [[{ type: 'team', id: 'a' }]] },
    withAccess: { withAccess: ['task:read'] },
  };

  for (const mode of ['test', 'production']) {
    for (const [name, marks] of Object.entries(handMarks)) {
      it(`${name} marks written by hand, without the middleware, are refused when the builder runs (APP_ENV ${mode})`, async () => {
        env(mode);
        const query = Task.query();
        query.Context.authz = marks;
        const executed = sinon.spy(db.driver('sqlite'), 'execute');

        const err = await outcome(query);

        expect(err).to.be.instanceOf(AuthzConfigError);
        expect((err as Error).message).to.match(/carries access marks but not the middleware that applies them/);
        expect(executed.callCount).to.equal(0);
      });
    }
  }

  it('a marked builder whose list middleware was removed is refused when it runs', async () => {
    env('test');
    const executed = sinon.spy(db.driver('sqlite'), 'execute');

    const err = await outcome(Task.query().accessible('task:read').removeMiddleware(AccessListMiddleware));

    expect(err).to.be.instanceOf(AuthzConfigError);
    expect((err as Error).message).to.match(/carries access marks but not the middleware that applies them/);
    expect(executed.callCount).to.equal(0);
  });

  describe('a mark set while the query runs its before hooks is refused, and no statement is sent', () => {
    const cases: { title: string; env: string; query: () => Q }[] = [
      {
        title: '.accessible() on the unmarked query the hook is given',
        env: 'test',
        query: () => Task.query().attachMiddleware(new HookMarks(0, (q) => selectOf(q)?.accessible('task:read'))),
      },
      {
        title: '.within() on the marked query the hook is given, after its list middleware ran',
        env: 'test',
        query: () =>
          Task.query()
            .accessible('task:read')
            .attachMiddleware(new HookMarks(200, (q) => selectOf(q)?.within({ type: 'team', id: 'a' }))),
      },
      {
        title: '.within() from a sub-query hook on the marked statement around it',
        env: 'test',
        query: () =>
          Task.query()
            .accessible('task:read')
            .whereIn(
              'id',
              Plain.query()
                .select('task_id')
                .attachMiddleware(new HookMarks(0, (q) => outerOf(q)?.within({ type: 'team', id: 'a' }))),
            ),
      },
      {
        title: '.accessible() from a sub-query hook on the unmarked statement around it (no guard in production)',
        env: 'production',
        query: () =>
          Task.query().whereIn(
            'id',
            Plain.query()
              .select('task_id')
              .attachMiddleware(new HookMarks(0, (q) => outerOf(q)?.accessible('task:read'))),
          ),
      },
    ];

    for (const c of cases) {
      it(c.title, async () => {
        env(c.env);
        const query = c.query();
        const marks = query.Context.authz;
        const executed = sinon.spy(db.driver('sqlite'), 'execute');

        const err = await outcome(query);

        expect(err).to.be.instanceOf(InvalidOperation);
        expect((err as Error).message).to.match(/while the query runs its beforeQueryExecution hooks/);
        expect(executed.callCount).to.equal(0);
        expect(query.Context.authz).to.equal(marks);
      });
    }
  });
});
