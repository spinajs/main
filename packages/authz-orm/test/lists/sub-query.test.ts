import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { AccessDenied, AuthzConfigError, DecisionAudit, authzStorage, runWithPrincipal } from '@spinajs/authz';
import type { AccessPlan, Permission, Principal } from '@spinajs/authz';
import { RecordingAudit, testHost } from '@spinajs/authz-testing';
// Values, not types: the relation decorators read the property type from the decorator metadata.
import { BelongsTo, HasMany, HasManyToMany, ModelBase, Relation, SelectQueryBuilder, SingleRelation } from '@spinajs/orm';

import { AccessResource, PlanTermCompiler } from '../../src/index.js';
import { TestDb } from '../support/db.js';
import type { Dialect } from '../support/db.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { FlagTerm } from '../support/flag-term.js';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
const bob: Principal = { type: 'user', id: 'bob', authenticated: true, source: 'test', attributes: {} };
const plans: Record<string, AccessPlan> = {
  alice: { kind: 'filter', permit: [{ op: 'test.flag', args: { flag: 'green' } }], deny: [] },
  bob: { kind: 'filter', permit: [{ op: 'test.flag', args: { flag: 'red' } }], deny: [] },
};
const green: AccessPlan = { kind: 'filter', permit: [{ op: 'test.flag', args: { flag: 'green' } }], deny: [] };
const none: AccessPlan = { kind: 'none', reason: { code: 'no_access' } };

// Builders are thenables, not Promises.
type Q = PromiseLike<ModelBase[]> & {
  accessible(p: string, o?: object): Q;
  within(r: object): Q;
  withAccess(p: string[]): Q;
  withFields(p: string): Q;
  unscoped(reason: string): Q;
  select(...c: string[]): Q;
  where(fn: (this: Q) => void): Q;
  where(column: string, value: unknown): Q;
  orWhere(column: string, value: unknown): Q;
  clone(): Q;
  whereIn(c: string, v: unknown): Q;
  whereNotIn(c: string, v: unknown): Q;
  whereExist(q: unknown, cb?: (this: Q) => void): Q;
  whereNotExists(q: unknown, cb?: (this: Q) => void): Q;
  innerJoin(relation: string, on: (this: Q) => void): Q;
  selectCondition(alias: string, condition: (this: Q) => void): Q;
  populate(relation: string, callback: (this: Q) => void): Q;
  withRecursive(foreignKey: string, primaryKey: string): Q;
  take(n: number): Q;
  skip(n: number): Q;
  first(): Promise<ModelBase | undefined>;
  selectCount(): Promise<number>;
  resultExists(): Promise<boolean>;
};
type Write = PromiseLike<unknown> & { whereIn(c: string, v: unknown): Write };
type M = Omit<typeof ModelBase, 'query' | 'update' | 'destroy'> & { query(): Q; update(v: object): Write; destroy(): Write };

const ids = (rows: unknown): string[] => (rows as { id: unknown }[]).map((r) => String(r.id)).sort();

const rowMarks: Record<string, (q: Q) => Q> = {
  withAccess: (q) => q.withAccess(['customer:read']),
  withFields: (q) => q.withFields('customer:read'),
};

/** What the call gave: the error, or the ids (or value) it returned, so a red run shows what leaked. */
async function outcome(principal: Principal, fn: () => PromiseLike<unknown>): Promise<unknown> {
  try {
    const result = await runWithPrincipal(principal, async () => fn());
    if (Array.isArray(result)) return ids(result);
    return result instanceof ModelBase ? String((result as unknown as { id: unknown }).id) : result;
  } catch (e) {
    return e;
  }
}

describe('authz-orm: a marked sub-query filters the sub-query', function () {
  this.timeout(60000);
  let db: TestDb;
  let pg = false;
  const undo: (() => void)[] = [];

  before(async () => {
    pg = await TestDb.postgresReachable();
    db = await TestDb.open({ postgres: pg });
  });

  after(async () => {
    await db?.close();
  });

  for (const dialect of ['sqlite', 'postgres'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let Task: M;
      let Plain: M;
      let Project: M;
      let TaskClass: typeof ModelBase;
      let PlainClass: typeof ModelBase;
      let executed: sinon.SinonSpy;
      let accessPlan: sinon.SinonStub;
      let audit: RecordingAudit;

      before(function () {
        if (dialect === 'postgres' && !pg) this.skip();
      });

      beforeEach(async () => {
        audit = new RecordingAudit();
        undo.push(testHost.registerInRoot(PlanTermCompiler, FlagTerm), testHost.registerInRoot(DecisionAudit, testHost.instance(audit)));
        const service = await (await testHost.domains()).service('root');
        accessPlan = sinon.stub(service, 'accessPlan').callsFake((principal: Principal) => Promise.resolve(plans[principal.id]));

        const TaskModel = await db.define(
          {
            name: 'Task',
            columns: { flag: 'TEXT', project_id: 'TEXT' },
            rows: [
              { id: 't1', flag: 'green', project_id: 'x0' },
              { id: 't2', flag: 'red', project_id: 'x1' },
            ],
            decorate: (c) => AccessResource('task')(c),
          },
          dialect,
        );
        TaskClass = TaskModel;
        Task = TaskModel as M;
        class PlainLinks extends ModelBase {
          @BelongsTo(TaskModel, 'task_id', 'id')
          public task!: SingleRelation<ModelBase>;
        }
        const PlainModel = await db.define(
          {
            base: PlainLinks,
            name: 'Plain',
            columns: { task_id: 'TEXT', note: 'TEXT' },
            rows: [
              { id: 'p1', task_id: 't1', note: 'a' },
              { id: 'p2', task_id: 't2', note: 'b' },
            ],
          },
          dialect,
        );
        PlainClass = PlainModel;
        Plain = PlainModel as M;
        const ProjectTask = await db.define(
          {
            name: 'ProjectTask',
            columns: { project_id: 'TEXT', task_id: 'TEXT' },
            rows: [
              { id: 'j1', project_id: 'x0', task_id: 't1' },
              { id: 'j2', project_id: 'x1', task_id: 't2' },
            ],
          },
          dialect,
        );
        class ProjectLinks extends ModelBase {
          @HasMany(TaskModel, { foreignKey: 'project_id', primaryKey: 'id' })
          public tasks!: Relation<ModelBase, ModelBase>;

          @HasManyToMany(ProjectTask, TaskModel, { targetModelPKey: 'id', sourceModelPKey: 'id', junctionModelTargetPk: 'task_id', junctionModelSourcePk: 'project_id' })
          public linked!: Relation<ModelBase, ModelBase>;
        }
        Project = (await db.define(
          {
            base: ProjectLinks,
            name: 'Project',
            columns: { title: 'TEXT' },
            rows: [
              { id: 'x0', title: 'zero' },
              { id: 'x1', title: 'one' },
            ],
          },
          dialect,
        )) as M;
        executed = sinon.spy(db.driver(dialect), 'execute');
      });

      afterEach(async () => {
        sinon.restore();
        for (const fn of undo.splice(0).reverse()) fn();
        await testHost.resetRoot();
        await db.clear();
      });

      const taskIds = () => Task.query().select('id');
      const readable = () => taskIds().accessible('task:read');

      /** Each form embeds `.accessible()` on Task; alice may read t1 (green) only, bob t2 (red) only. */
      const forms: Record<string, { run: () => PromiseLike<unknown>; alice: unknown; bob: unknown }> = {
        'whereIn(column, query)': { run: () => Plain.query().whereIn('task_id', readable()), alice: ['p1'], bob: ['p2'] },
        'whereNotIn(column, query)': { run: () => Plain.query().whereNotIn('task_id', readable()), alice: ['p2'], bob: ['p1'] },
        'whereExist(query)': { run: () => Plain.query().whereExist(Task.query().accessible('task:read').where('id', 't2')), alice: [], bob: ['p1', 'p2'] },
        'whereNotExists(query)': { run: () => Plain.query().whereNotExists(Task.query().accessible('task:read').where('id', 't2')), alice: ['p1', 'p2'], bob: [] },
        "whereExist('belongsTo', callback)": {
          run: () =>
            Plain.query().whereExist('task', function () {
              this.accessible('task:read');
            }),
          alice: ['p1'],
          bob: ['p2'],
        },
        "whereExist('hasMany', callback)": {
          run: () =>
            Project.query().whereExist('tasks', function () {
              this.accessible('task:read');
            }),
          alice: ['x0'],
          bob: ['x1'],
        },
        "whereExist('manyToMany', callback) with the query inside the join": {
          run: () =>
            Project.query().whereExist('linked', function () {
              this.whereIn('id', readable());
            }),
          alice: ['x0'],
          bob: ['x1'],
        },
        'a nested group': {
          run: () =>
            Plain.query().where(function () {
              this.whereIn('task_id', readable());
            }),
          alice: ['p1'],
          bob: ['p2'],
        },
        'an unmarked sub-query holding the marked one': { run: () => Plain.query().whereIn('task_id', taskIds().whereIn('id', readable())), alice: ['p1'], bob: ['p2'] },
        'a condition column': {
          run: () =>
            Plain.query()
              .select('*')
              .selectCondition('visible', function () {
                this.whereIn('task_id', readable());
              }),
          alice: ['p1', 'p2'],
          bob: ['p1', 'p2'],
        },
        'a to-one populate callback': {
          run: () =>
            Plain.query().populate('task', function () {
              this.whereIn('id', readable());
            }),
          alice: ['p1'],
          bob: ['p2'],
        },
        'first()': { run: () => Plain.query().where('id', 'p2').whereIn('task_id', readable()).first(), alice: undefined, bob: 'p2' },
        'selectCount()': { run: () => Plain.query().whereIn('task_id', readable()).selectCount(), alice: 1, bob: 1 },
        'resultExists()': { run: () => Plain.query().where('id', 'p2').whereIn('task_id', readable()).resultExists(), alice: false, bob: true },
        'a page': { run: () => Plain.query().whereIn('task_id', readable()).take(10).skip(0), alice: ['p1'], bob: ['p2'] },
      };

      for (const [form, { run, alice: forAlice, bob: forBob }] of Object.entries(forms)) {
        it(`${form}: the sub-query is filtered for the principal the statement runs as`, async () => {
          expect(await outcome(alice, run), 'alice').to.deep.equal(forAlice);
          expect(await outcome(bob, run), 'bob').to.deep.equal(forBob);
        });
      }

      const refused: Record<string, () => PromiseLike<unknown>> = {
        '.withAccess()': () => Plain.query().whereIn('task_id', taskIds().withAccess(['task:read'])),
        '.withFields()': () => Plain.query().whereIn('task_id', taskIds().withFields('task:read')),
      };

      for (const [form, run] of Object.entries(refused)) {
        it(`${form} on a sub-query: AuthzConfigError before any SQL is sent, for both principals`, async () => {
          for (const principal of [alice, bob]) {
            const result = await outcome(principal, run);
            expect(result, `${principal.id} got ${JSON.stringify(result)}`).to.be.instanceOf(AuthzConfigError);
            expect((result as Error).message).to.match(/^authz-orm: \.with(Access|Fields)\(\) on a sub-query has no effect: it adds columns/);
            expect(executed.callCount, `${principal.id}: statements sent`).to.equal(0);
          }
        });
      }

      // `note` is a column of the plain row only: no column of the joined task can overwrite it.
      it('a join callback: the joined rows are filtered for the principal the statement runs as', async () => {
        const notes = async (principal: Principal) =>
          (
            (await runWithPrincipal(principal, async () =>
              Plain.query().innerJoin('task', function () {
                this.whereIn('id', readable());
              }),
            )) as unknown as { note: unknown }[]
          ).map((r) => String(r.note));

        expect(await notes(alice), 'alice').to.deep.equal(['a']);
        expect(await notes(bob), 'bob').to.deep.equal(['b']);
      });

      it('a builder streamed twice plans its sub-query for each principal', async () => {
        const driver = db.driver(dialect) as unknown as { canStreamNatively(): Promise<boolean>; executeStream(b: unknown, o: unknown): AsyncIterable<unknown>; execute(b: unknown): Promise<unknown[]> };
        // Stream through execute() so that stream() takes the cursor path, as on a server database.
        sinon.stub(driver, 'canStreamNatively').resolves(true);
        sinon.stub(driver, 'executeStream').callsFake(async function* (b: unknown) {
          yield* await driver.execute(b);
        });
        const query = Plain.query().whereIn('task_id', readable()) as unknown as { stream(): AsyncIterable<ModelBase> };
        const streamed = (principal: Principal) =>
          runWithPrincipal(principal, async () => {
            const rows: ModelBase[] = [];
            for await (const row of query.stream()) rows.push(row);
            return ids(rows);
          });

        expect(await streamed(alice)).to.deep.equal(['p1']);
        expect(await streamed(bob)).to.deep.equal([]);
      });

      it('a condition column over a marked sub-query is computed for the principal', async () => {
        const visible = async (principal: Principal) =>
          ((await runWithPrincipal(principal, async () => forms['a condition column'].run())) as { id: unknown; visible: unknown }[]).map((r) => [String(r.id), Boolean(r.visible)]).sort();

        expect(await visible(alice)).to.deep.equal([
          ['p1', true],
          ['p2', false],
        ]);
        expect(await visible(bob)).to.deep.equal([
          ['p1', false],
          ['p2', true],
        ]);
      });

      it('update and delete with a marked sub-query change only the rows the sub-query allows', async () => {
        expect(await outcome(alice, () => Plain.update({ note: 'changed' }).whereIn('task_id', readable()))).not.to.be.instanceOf(Error);
        expect(await outcome(bob, () => Plain.destroy().whereIn('task_id', readable()))).not.to.be.instanceOf(Error);

        expect((await db.rows(PlainClass)).map((r) => [String(r.id), r.note])).to.deep.equal([['p1', 'changed']]);
      });

      it('the message of .withAccess() and .withFields() on a sub-query says what to do instead', async () => {
        for (const [extra, run] of Object.entries(refused)) {
          const columns = (await outcome(alice, run)) as Error;
          expect(columns.message, extra).to.match(/^authz-orm: \.with(Access|Fields)\(\) on a sub-query has no effect: it adds columns/);
          expect(columns.message, extra).to.contain('call .accessible() on it');
        }
      });

      it('an unmarked sub-query runs as before, with the same SQL', async () => {
        const quote = (n: string) => (dialect === 'sqlite' ? `\`${n}\`` : `"${n}"`);
        const plain = db.table(PlainClass);
        const task = db.table(TaskClass);
        expect(await outcome(alice, () => Plain.query().whereIn('task_id', taskIds().where('flag', 'red')))).to.deep.equal(['p2']);
        const sql = (executed.firstCall.args[0] as { toDB(): { expression: string } }).toDB().expression;
        expect(sql).to.equal(`SELECT * FROM ${quote(plain)} WHERE ${quote('task_id')} IN ( SELECT ${quote('id')} FROM ${quote(task)} WHERE ${quote('flag')} = ? )`);
      });

      it('.unscoped() on a sub-query asks for no filter and is audited', async () => {
        expect(await outcome(alice, () => Plain.query().whereIn('task_id', taskIds().unscoped('report')))).to.deep.equal(['p1', 'p2']);
        await new Promise((resolve) => setImmediate(resolve));

        expect(audit.of('unscoped')).to.deep.equal([{ kind: 'unscoped', principal: { type: 'user', id: 'alice' }, reason: 'report', resource: { type: 'task' } }]);
      });

      it('a mark on the outer query still filters, with an unmarked sub-query inside', async () => {
        const outer = () => Task.query().accessible('task:read').whereIn('id', Plain.query().select('task_id'));
        expect(await outcome(alice, outer)).to.deep.equal(['t1']);
        expect(await outcome(bob, outer)).to.deep.equal(['t2']);
      });

      it('a marked outer query with a marked sub-query plans the outer query first, then the sub-query', async () => {
        accessPlan.resetHistory();
        expect(await outcome(alice, () => Task.query().accessible('task:list').whereIn('id', readable()))).to.deep.equal(['t1']);
        expect(accessPlan.getCalls().map((c) => c.args[1] as unknown)).to.deep.equal(['task:list', 'task:read']);
      });

      it('the alternative: the ids of an executed .accessible() select, passed as values', async () => {
        const visible = async () => {
          const permitted = ids(await Task.query().select('id').accessible('task:read'));
          return Plain.query().whereIn('task_id', permitted);
        };
        expect(await outcome(alice, visible)).to.deep.equal(['p1']);
        expect(await outcome(bob, visible)).to.deep.equal(['p2']);
      });
    });
  }
});

describe('authz marks on a sub-query', function () {
  this.timeout(60000);
  let db: TestDb;
  let plan: sinon.SinonStub;
  let audit: RecordingAudit;
  const undo: (() => void)[] = [];
  let Customer: M;
  let Invoice: M;
  let InvoiceRows: typeof ModelBase;

  before(async () => {
    db = await TestDb.open({ postgres: false });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    audit = new RecordingAudit();
    undo.push(testHost.registerInRoot(PlanTermCompiler, FlagTerm), testHost.registerInRoot(DecisionAudit, testHost.instance(audit)));
    const service = await (await testHost.domains()).service('root');
    plan = sinon.stub(service, 'accessPlan').resolves(green);
    await createAncestorTable(db, 'sqlite');

    const CustomerModel = await db.define({
      name: 'Customer',
      columns: { flag: 'TEXT', country: 'TEXT' },
      rows: [
        { id: 'c1', flag: 'green', country: 'PL' },
        { id: 'c2', flag: 'red', country: 'PL' },
        { id: 'c3', flag: 'green', country: 'DE' },
      ],
      decorate: (c) => AccessResource('customer')(c),
    });
    Customer = CustomerModel as M;
    const Line = await db.define({
      name: 'Line',
      columns: { flag: 'TEXT', invoice_id: 'TEXT' },
      rows: [
        { id: 'l1', flag: 'green', invoice_id: 'i1' },
        { id: 'l2', flag: 'red', invoice_id: 'i2' },
        { id: 'l3', flag: 'green', invoice_id: 'i3' },
      ],
      decorate: (c) => AccessResource('line')(c),
    });
    class InvoiceLinks extends ModelBase {
      @BelongsTo(CustomerModel, 'customer_id', 'id')
      public customer!: SingleRelation<ModelBase>;

      @HasMany(Line, { foreignKey: 'invoice_id', primaryKey: 'id' })
      public lines!: Relation<ModelBase, ModelBase>;
    }
    InvoiceRows = await db.define({
      base: InvoiceLinks,
      name: 'Invoice',
      columns: { flag: 'TEXT', customer_id: 'TEXT' },
      rows: [
        { id: 'i1', flag: 'green', customer_id: 'c1' },
        { id: 'i2', flag: 'green', customer_id: 'c2' },
        { id: 'i3', flag: 'green', customer_id: 'c3' },
        { id: 'i4', flag: 'red', customer_id: 'c1' },
      ],
      decorate: (c) => AccessResource('invoice')(c),
    });
    Invoice = InvoiceRows as M;
  });

  afterEach(async () => {
    sinon.restore();
    for (const fn of undo.splice(0).reverse()) fn();
    await testHost.resetRoot();
    await db.clear();
    await dropAncestorTable(db, 'sqlite');
  });

  const as = <T>(fn: () => PromiseLike<T>) => runWithPrincipal(alice, async () => fn());
  const readableCustomers = () => Customer.query().accessible('customer:read').select('id');
  const invoices = () => Invoice.query().unscoped('list');

  async function failure(fn: () => PromiseLike<unknown>): Promise<unknown> {
    try {
      await as(fn);
    } catch (e) {
      return e;
    }
    return undefined;
  }

  it('.accessible() in a belongsTo whereExist() callback filters the sub-query', async () => {
    const rows = await as(() =>
      Invoice.query()
        .accessible('invoice:read')
        .whereExist('customer', function () {
          this.accessible('customer:read').where('country', 'PL');
        }),
    );

    expect(ids(rows)).to.deep.equal(['i1']);
    expect(plan.getCalls().map((c) => c.args.slice(0, 3) as unknown[])).to.deep.equal([
      [alice, 'invoice:read', 'invoice'],
      [alice, 'customer:read', 'customer'],
    ]);
  });

  it('.accessible() in a hasMany whereExist() callback filters the sub-query', async () => {
    const rows = await as(() =>
      invoices().whereExist('lines', function () {
        this.accessible('line:read');
      }),
    );

    expect(ids(rows)).to.deep.equal(['i1', 'i3']);
  });

  it('.within() narrows a sub-query', async () => {
    const rows = await as(() =>
      invoices().whereExist('customer', function () {
        this.within({ type: 'customer', id: 'c1' });
      }),
    );

    expect(ids(rows)).to.deep.equal(['i1', 'i4']);
  });

  for (const [name, mark] of Object.entries(rowMarks)) {
    it(`.${name}() in a sub-query throws at the call`, () => {
      expect(() =>
        Invoice.query().whereExist('customer', function () {
          mark(this);
        }),
      ).to.throw(AuthzConfigError, /has no effect: it adds columns/);
    });

    it(`.${name}() set before the query became a sub-query is refused when the statement runs`, async () => {
      const err = await failure(() => invoices().whereIn('customer_id', mark(Customer.query()).select('id')));

      expect(err).to.be.instanceOf(AuthzConfigError);
      expect((err as Error).message).to.match(/has no effect: it adds columns/);
    });
  }

  it('a none plan of a sub-query is AccessDenied; onNone: empty makes the sub-query match no row', async () => {
    plan.callsFake(async (_principal: Principal, permission: Permission): Promise<AccessPlan> => (permission === 'customer:read' ? none : green));

    const err = await failure(() =>
      invoices().whereExist('customer', function () {
        this.accessible('customer:read');
      }),
    );
    expect(err).to.be.instanceOf(AccessDenied);

    const rows = await as(() =>
      invoices().whereExist('customer', function () {
        this.accessible('customer:read', { onNone: 'empty' });
      }),
    );
    expect(rows).to.deep.equal([]);
  });

  it('.unscoped() on a sub-query is audited', async () => {
    await as(() =>
      Invoice.query()
        .accessible('invoice:read')
        .whereExist('customer', function () {
          this.unscoped('billing export');
        }),
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(audit.of('unscoped')).to.deep.equal([{ kind: 'unscoped', principal: { type: 'user', id: 'alice' }, reason: 'billing export', resource: { type: 'customer' } }]);
  });

  it('every execution plans the sub-query again, for the principal it runs as', async () => {
    const query = invoices().whereIn('customer_id', readableCustomers());
    const copy = query.clone();

    await as(() => query);
    await runWithPrincipal(bob, async () => copy);

    expect(plan.getCalls().map((c): unknown[] => [(c.args[0] as Principal).id, c.args[1] as unknown])).to.deep.equal([
      ['alice', 'customer:read'],
      ['bob', 'customer:read'],
    ]);
  });

  it('an update with a marked sub-query changes only the rows the sub-query allows', async () => {
    await as(() => Invoice.update({ flag: 'x' }).whereIn('customer_id', readableCustomers()));

    const changed = (await db.rows(InvoiceRows)).filter((r) => r.flag === 'x').map((r) => String(r.id));
    expect(changed.sort()).to.deep.equal(['i1', 'i3', 'i4']);
  });

  it('a route that filters rows by fields adds no field column to a marked sub-query', async () => {
    const customers = readableCustomers();
    const sub: unknown = customers;
    if (!(sub instanceof SelectQueryBuilder)) throw new Error('not a select builder');
    const before = sub.Middlewares.length;

    const rows = await authzStorage().run({ Principal: alice, AuthzRowFields: true }, async () => await invoices().whereIn('customer_id', customers));

    expect(ids(rows)).to.deep.equal(['i1', 'i3', 'i4']);
    expect(sub.Middlewares).to.have.length(before);
  });

  it('a sub-query without a mark is left as it is', async () => {
    const rows = await as(() =>
      Invoice.query()
        .accessible('invoice:read')
        .whereExist('customer', function () {
          this.where('country', 'PL');
        }),
    );

    expect(ids(rows)).to.deep.equal(['i1', 'i2']);
    expect(plan.callCount).to.equal(1);
  });

  it('a mark on a recursive sub-query is refused: it would filter the start rows only', async () => {
    // n2 is a red child of the green n1: a filter on the start rows only lets n2, and so r2, through.
    const Node = (await db.define({
      name: 'Node',
      columns: { flag: 'TEXT', parent_id: 'TEXT' },
      rows: [
        { id: 'n1', flag: 'green', parent_id: null },
        { id: 'n2', flag: 'red', parent_id: 'n1' },
      ],
      decorate: (c) => AccessResource('node')(c),
    })) as M;
    const Ref = (await db.define({
      name: 'Ref',
      columns: { node_id: 'TEXT' },
      rows: [
        { id: 'r1', node_id: 'n1' },
        { id: 'r2', node_id: 'n2' },
      ],
    })) as M;
    const executed = sinon.spy(db.driver('sqlite'), 'execute');
    const forms: Record<string, () => PromiseLike<unknown>> = {
      'marked before withRecursive()': () => Ref.query().whereIn('node_id', Node.query().select('id').accessible('node:read').withRecursive('parent_id', 'id').where('id', 'n1')),
      'marked after withRecursive()': () => Ref.query().whereIn('node_id', Node.query().select('id').withRecursive('parent_id', 'id').where('id', 'n1').accessible('node:read')),
    };

    for (const [form, run] of Object.entries(forms)) {
      const err = await outcome(alice, run);
      expect(err, `${form}: ${JSON.stringify(err)}`).to.be.instanceOf(AuthzConfigError);
      // `recursive query` too: the refusal of a recursive statement (ox-05) refuses a mark set after withRecursive() at the call.
      expect((err as Error).message, form).to.match(/recursive (sub-)?query/);
    }
    expect(executed.callCount).to.equal(0);
  });

  it('the filter of a sub-query stays ANDed with a where of the sub-query that ends in an OR', async () => {
    const rows = await as(() =>
      invoices().whereExist('customer', function () {
        this.accessible('customer:read').where('country', 'PL').orWhere('country', 'DE');
      }),
    );

    expect(ids(rows)).to.deep.equal(['i1', 'i3', 'i4']);
  });
});
