import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { AccessDenied, AuthzConfigError, DecisionAudit, runWithPrincipal } from '@spinajs/authz';
import type { AccessPlan, AuthzService, Principal } from '@spinajs/authz';
import { RecordingAudit, testHost } from '@spinajs/authz-testing';
import { BelongsTo, HasMany, RawQuery, Relation, SingleRelation } from '@spinajs/orm';
import type { BuilderContext, ModelBase } from '@spinajs/orm';

import { AccessResource, PlanTermCompiler } from '../../src/index.js';
import { AccessListMiddleware } from '../../src/lists/middleware.js';
import { TestDb } from '../support/db.js';
import type { Dialect } from '../support/db.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { FlagTerm } from '../support/flag-term.js';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
const green: AccessPlan = { kind: 'filter', permit: [{ op: 'test.flag', args: { flag: 'green' } }], deny: [] };

type Q = Promise<ModelBase[]> & { accessible(p: string, o?: object): Q; unscoped(r: string): Q; where(...a: unknown[]): Q; orWhere(...a: unknown[]): Q; clone(): Q; Context: BuilderContext };
type Conditions = { where(c: string, v: unknown): Conditions; orWhere(c: string, v: unknown): Conditions };
type M = typeof ModelBase & { query(): Q; where(...a: unknown[]): Q; update(v: object): Promise<{ RowsAffected: number }> & { accessible(p: string, o?: object): Promise<{ RowsAffected: number }> }; destroy(pk?: unknown): Promise<unknown> & { accessible(p: string): Promise<unknown> } };

const ids = (rows: ModelBase[]) => rows.map((r) => String((r as unknown as { id: unknown }).id)).sort();

describe('.accessible() and .unscoped()', function () {
  this.timeout(60000);
  let db: TestDb;
  let pg = false;
  let service: AuthzService;
  let plan: sinon.SinonStub;
  let audit: RecordingAudit;
  const undo: (() => void)[] = [];

  before(async () => {
    pg = await TestDb.postgresReachable();
    db = await TestDb.open({ postgres: pg });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    audit = new RecordingAudit();
    undo.push(testHost.registerInRoot(PlanTermCompiler, FlagTerm), testHost.registerInRoot(DecisionAudit, testHost.instance(audit)));
    service = await (await testHost.domains()).service('root');
    plan = sinon.stub(service, 'accessPlan').resolves(green);
  });

  afterEach(async () => {
    sinon.restore();
    for (const fn of undo.splice(0).reverse()) fn();
    await testHost.resetRoot();
  });

  for (const dialect of ['sqlite', 'postgres'] as const satisfies readonly Dialect[]) {
    describe(dialect, () => {
      let Task: M;
      let Plain: M;

      before(function () {
        if (dialect === 'postgres' && !pg) this.skip();
      });

      beforeEach(async () => {
        await createAncestorTable(db, dialect);
        Task = (await db.define(
          {
            name: 'Task',
            columns: { flag: 'TEXT', title: 'TEXT' },
            rows: [
              { id: 't1', flag: 'green', title: 'a' },
              { id: 't2', flag: 'red', title: 'b' },
              { id: 't3', flag: 'green', title: 'c' },
            ],
            decorate: (c) => AccessResource('task')(c),
          },
          dialect,
        )) as M;
        Plain = (await db.define({ name: 'Plain', columns: { title: 'TEXT' } }, dialect)) as M;
      });

      afterEach(async () => {
        await db.clear();
        await dropAncestorTable(db, dialect);
      });

      // Builders are thenables, not Promises.
      const as = <T>(fn: () => PromiseLike<T>) => runWithPrincipal(alice, async () => fn());

      it('filters a select by the plan, for the current principal, with the env given', async () => {
        expect(ids(await as(() => Task.query().accessible('task:read')))).to.deep.equal(['t1', 't3']);
        expect(plan.firstCall.args.slice(0, 3)).to.deep.equal([alice, 'task:read', 'task']);
        expect(plan.firstCall.args[3]).to.equal(undefined);
        await as(() => Task.query().accessible('task:read', { env: { ip: '10.0.0.1' } }));
        expect(plan.secondCall.args[3]).to.deep.equal({ ip: '10.0.0.1' });
      });

      it("keeps the caller's where in one group: an orWhere cannot widen the plan", async () => {
        const rows = await as(() => Task.where('title', 'a').orWhere('title', 'b').accessible('task:read'));
        expect(ids(rows)).to.deep.equal(['t1']);
      });

      it('a raw condition with an OR in a belongsTo populate callback cannot widen the plan', async () => {
        type RawConditions = { where(raw: RawQuery): RawConditions };
        const Carrier = await db.define(
          {
            name: 'Carrier',
            columns: { name: 'TEXT' },
            rows: [
              { id: 'c1', name: 'dhl' },
              { id: 'c2', name: 'ups' },
            ],
          },
          dialect,
        );
        const Shipment = (await db.define(
          {
            name: 'Shipment',
            columns: { flag: 'TEXT', title: 'TEXT', carrier_id: 'TEXT' },
            rows: [
              { id: 's1', flag: 'green', title: 'a', carrier_id: 'c1' },
              { id: 's2', flag: 'red', title: 'b', carrier_id: 'c2' },
            ],
            decorate: (c, proto) => {
              AccessResource('task')(c);
              Reflect.defineMetadata('design:type', SingleRelation, proto, 'carrier');
              (BelongsTo(Carrier, 'carrier_id', 'id') as PropertyDecorator)(proto, 'carrier');
            },
          },
          dialect,
        )) as M;
        // compiled after restrict() ran: flat, `( plan ) AND 1 = 0 OR 1 = 1` would return the red s2
        const withRawOr = (query: object) =>
          (query as { populate(r: string, cb: (this: RawConditions) => void): Q }).populate('carrier', function () {
            this.where(RawQuery.create('1 = 0 OR 1 = 1'));
          });

        expect(ids(await as(() => withRawOr(Shipment.query().accessible('task:read'))))).to.deep.equal(['s1']);
        expect(ids(await as(() => withRawOr(Shipment.where('title', 'b').accessible('task:read'))))).to.deep.equal([]);
      });

      it('an orWhere in a belongsTo populate callback cannot widen the plan', async () => {
        const Carrier = await db.define(
          {
            name: 'Carrier',
            columns: { name: 'TEXT' },
            rows: [
              { id: 'c1', name: 'dhl' },
              { id: 'c2', name: 'ups' },
            ],
          },
          dialect,
        );
        const Shipment = (await db.define(
          {
            name: 'Shipment',
            columns: { flag: 'TEXT', title: 'TEXT', carrier_id: 'TEXT' },
            rows: [
              { id: 's1', flag: 'green', title: 'a', carrier_id: 'c1' },
              { id: 's2', flag: 'red', title: 'b', carrier_id: 'c2' },
            ],
            decorate: (c, proto) => {
              AccessResource('task')(c);
              // What emitDecoratorMetadata records for a `SingleRelation<…>` property.
              Reflect.defineMetadata('design:type', SingleRelation, proto, 'carrier');
              (BelongsTo(Carrier, 'carrier_id', 'id') as PropertyDecorator)(proto, 'carrier');
            },
          },
          dialect,
        )) as M;
        // s2 is red, so the plan denies it whichever carrier the callback matches
        const viaCarrier = async (query: object, carrier: string) =>
          ids(
            await as(() =>
              (query as { populate(r: string, cb: (this: Conditions) => void): Q }).populate('carrier', function () {
                this.where('name', carrier).orWhere('name', 'ups');
              }),
            ),
          );

        expect(await viaCarrier(Shipment.where('title', 'zzz').accessible('task:read'), 'none')).to.deep.equal([]);
        expect(await viaCarrier(Shipment.query().accessible('task:read'), 'none')).to.deep.equal([]);
        expect(await viaCarrier(Shipment.query().accessible('task:read'), 'dhl')).to.deep.equal(['s1']);
      });

      it('an orWhere on a relation column stays inside the caller group', async () => {
        const Carrier = await db.define(
          {
            name: 'Carrier',
            columns: { name: 'TEXT' },
            rows: [
              { id: 'c1', name: 'dhl' },
              { id: 'c2', name: 'ups' },
            ],
          },
          dialect,
        );
        const Shipment = (await db.define(
          {
            name: 'Shipment',
            columns: { flag: 'TEXT', title: 'TEXT', carrier_id: 'TEXT' },
            rows: [
              { id: 's1', flag: 'green', title: 'a', carrier_id: 'c1' },
              { id: 's2', flag: 'red', title: 'b', carrier_id: 'c2' },
            ],
            decorate: (c, proto) => {
              AccessResource('task')(c);
              Reflect.defineMetadata('design:type', SingleRelation, proto, 'carrier');
              (BelongsTo(Carrier, 'carrier_id', 'id') as PropertyDecorator)(proto, 'carrier');
            },
          },
          dialect,
        )) as M;

        // s2 is red, so the plan denies it whichever carrier the OR matches
        expect(ids(await as(() => Shipment.where('title', 'zzz').orWhere('carrier.name', 'ups').accessible('task:read')))).to.deep.equal([]);
        expect(ids(await as(() => Shipment.where('title', 'zzz').orWhere('carrier.name', 'dhl').accessible('task:read')))).to.deep.equal(['s1']);
      });

      it('filters updates and deletes the same way', async () => {
        await as(() => Task.update({ title: 'x' }).accessible('task:update'));
        expect(
          (await db.rows(Task))
            .filter((r) => r.title === 'x')
            .map((r) => r.id)
            .sort(),
        ).to.deep.equal(['t1', 't3']);
        // The ORM refuses a destroy() without primary keys; t2 is listed so only the plan keeps it.
        await as(() => Task.destroy(['t1', 't2', 't3']).accessible('task:delete'));
        expect((await db.rows(Task)).map((r) => r.id)).to.deep.equal(['t2']);
      });

      it('a none plan is AccessDenied with its reason; an all plan filters nothing', async () => {
        plan.resolves({ kind: 'none', reason: { code: 'no_access' } });
        let err: unknown;
        try {
          await as(() => Task.query().accessible('task:read'));
        } catch (e) {
          err = e;
        }
        expect(err).to.be.instanceOf(AccessDenied);
        expect((err as AccessDenied).decision.reason).to.deep.equal({ code: 'no_access' });
        plan.resolves({ kind: 'filter', permit: 'all', deny: [] });
        expect(ids(await as(() => Task.query().accessible('task:read')))).to.deep.equal(['t1', 't2', 't3']);
      });

      it("onNone: 'empty' turns a none plan into no rows; a filter plan still filters", async () => {
        plan.resolves({ kind: 'none', reason: { code: 'no_access' } });
        expect(await as(() => Task.query().accessible('task:read', { onNone: 'empty' }))).to.deep.equal([]);
        expect(await as(() => Task.where('title', 'a').orWhere('title', 'b').accessible('task:read', { onNone: 'empty' }))).to.deep.equal([]);
        await as(() => Task.update({ title: 'x' }).accessible('task:update', { onNone: 'empty' }));
        expect((await db.rows(Task)).filter((r) => r.title === 'x')).to.deep.equal([]);
        plan.resolves(green);
        expect(ids(await as(() => Task.query().accessible('task:read', { onNone: 'empty' })))).to.deep.equal(['t1', 't3']);
      });

      it("a populated child list with onNone: 'empty' loads the parent without children when the child plan is none", async () => {
        const Offer = (await db.define(
          {
            name: 'Offer',
            columns: { campaign_id: 'TEXT', flag: 'TEXT' },
            rows: [
              { id: 'o1', campaign_id: 'c1', flag: 'green' },
              { id: 'o2', campaign_id: 'c1', flag: 'red' },
            ],
            decorate: (c) => AccessResource('offer')(c),
          },
          dialect,
        )) as M;
        const Campaign = (await db.define(
          {
            name: 'Campaign',
            columns: { title: 'TEXT' },
            rows: [{ id: 'c1', title: 'spring' }],
            decorate: (c, proto) => {
              AccessResource('campaign')(c);
              // What emitDecoratorMetadata records for a `Relation<…>` property; HasMany picks the list class from it.
              Reflect.defineMetadata('design:type', Relation, proto, 'offers');
              HasMany(Offer, { foreignKey: 'campaign_id', primaryKey: 'id' })(proto, 'offers');
            },
          },
          dialect,
        )) as M;
        const offers = (perm: string, onNone?: 'deny' | 'empty') => async () => {
          const rows = await as(() =>
            Campaign.query()
              .accessible('campaign:read')
              .populate('offers', function () {
                this.accessible(perm, onNone ? { onNone } : undefined);
              }),
          );
          return rows.map((c) => [...(c as unknown as { offers: Iterable<ModelBase> }).offers].map((o) => String((o as unknown as { id: unknown }).id)).sort());
        };
        plan.callsFake(async (_p: Principal, permission: string) => (permission === 'offer:read' ? { kind: 'none', reason: { code: 'no_access' } } : { kind: 'filter', permit: 'all', deny: [] }));

        expect(await offers('offer:read', 'empty')()).to.deep.equal([[]]);
        let err: unknown;
        try {
          await offers('offer:read')();
        } catch (e) {
          err = e;
        }
        expect(err).to.be.instanceOf(AccessDenied);

        plan.callsFake(async (_p: Principal, permission: string) => (permission === 'offer:read' ? green : { kind: 'filter', permit: 'all', deny: [] }));
        expect(await offers('offer:read', 'empty')()).to.deep.equal([['o1']]);
      });

      it('a plan that fails to compile leaves the builder as the caller wrote it', async () => {
        const broken: AccessPlan = { kind: 'filter', permit: [{ op: 'nope', args: {} }], deny: [] };
        plan.callsFake(async (_p: Principal, permission: string) => (permission === 'task:delete' ? broken : green));
        type B = Q & { toDB(): { expression: string; bindings: unknown[] }; withAccess(p: string[]): B; within(r: object): B };
        const builders: (() => B)[] = [
          () => Task.query().where('title', 'a').orWhere('title', 'b').accessible('task:delete') as unknown as B,
          () => (Task.query().where('title', 'a').orWhere('title', 'b').accessible('task:read') as unknown as B).within({ type: 'project', id: 'p1' }).withAccess(['task:delete']),
        ];
        for (const make of builders) {
          const query = make();
          const before = query.toDB();
          let err: unknown;
          try {
            await as(() => new AccessListMiddleware().beforeQueryExecution(query as never));
          } catch (e) {
            err = e;
          }
          expect(err).to.be.instanceOf(AuthzConfigError);
          expect(query.toDB()).to.deep.equal(before);
        }
      });

      it("onNone: 'deny' is the default", async () => {
        plan.resolves({ kind: 'none', reason: { code: 'no_access' } });
        let err: unknown;
        try {
          await as(() => Task.query().accessible('task:read', { onNone: 'deny' }));
        } catch (e) {
          err = e;
        }
        expect(err).to.be.instanceOf(AccessDenied);
      });

      it('unscoped runs unfiltered and audits once', async () => {
        expect(ids(await as(() => Task.query().unscoped('nightly export')))).to.deep.equal(['t1', 't2', 't3']);
        await new Promise((r) => setImmediate(r));
        expect(audit.of('unscoped')).to.deep.equal([{ kind: 'unscoped', principal: { type: 'user', id: 'alice' }, reason: 'nightly export', resource: { type: 'task' } }]);
        expect(plan.called).to.equal(false);
      });

      it('refuses misuse at call time', () => {
        expect(() => Plain.query().accessible('plain:read')).to.throw(AuthzConfigError, /@AccessResource/);
        expect(() => Task.query().accessible('not a permission')).to.throw(AuthzConfigError, /permission/);
        expect(() => Task.query().accessible('task:read').unscoped('x')).to.throw(AuthzConfigError, /exclude each other/);
        expect(() => Task.query().unscoped('x').accessible('task:read')).to.throw(AuthzConfigError, /exclude each other/);
        expect(() => Task.query().accessible('task:read').accessible('task:update')).to.throw(AuthzConfigError, /one permission/);
        expect(() => Task.query().unscoped('')).to.throw(AuthzConfigError, /reason/);
        expect(() => Task.query().accessible('task:read', { onNone: 'skip' as 'empty' })).to.throw(AuthzConfigError, /onNone/);
      });

      it('a clone keeps the marks', () => {
        const q = Task.query().accessible('task:read');
        expect(q.clone().Context.authz).to.deep.equal({ accessible: 'task:read' });
        expect(Task.query().accessible('task:read', { onNone: 'empty' }).clone().Context.authz).to.deep.equal({ accessible: 'task:read', onNone: 'empty' });
      });

      describe('on a recursive query', () => {
        type RQ = PromiseLike<ModelBase[]> & { accessible(p: string): RQ; unscoped(r: string): RQ; within(r: object): RQ; withAccess(p: string[]): RQ; withFields(p: string): RQ; where(c: string, v: unknown): RQ; withRecursive(key: string, pk: string): RQ };
        type Tree = Omit<typeof ModelBase, 'query'> & { query(): RQ };
        const recursiveMarks: Record<string, (q: RQ) => RQ> = {
          accessible: (q) => q.accessible('node:read'),
          within: (q) => q.within({ type: 'project', id: 'p1' }),
          withAccess: (q) => q.withAccess(['node:read']),
          withFields: (q) => q.withFields('node:read'),
        };
        let Node: Tree;
        let executed: sinon.SinonSpy;

        beforeEach(async () => {
          // n3 is hidden by the plan, n4 beneath it too; the walk from n1 reaches both
          Node = (await db.define(
            {
              name: 'Node',
              columns: { flag: 'TEXT', parent_id: 'TEXT' },
              rows: [
                { id: 'n1', flag: 'green', parent_id: null },
                { id: 'n2', flag: 'green', parent_id: 'n1' },
                { id: 'n3', flag: 'red', parent_id: 'n1' },
                { id: 'n4', flag: 'red', parent_id: 'n3' },
              ],
              decorate: (c) => AccessResource('node')(c),
            },
            dialect,
          )) as Tree;
          executed = sinon.spy(db.driver(dialect), 'execute');
        });

        const outcome = async (query: () => RQ): Promise<unknown> => {
          try {
            return ids(await as(query));
          } catch (e) {
            return e;
          }
        };

        it('.accessible() set before withRecursive() is refused when the query runs, before any plan is fetched', async () => {
          const err = await outcome(() => Node.query().accessible('node:read').where('id', 'n1').withRecursive('parent_id', 'id'));
          expect(err).to.be.instanceOf(AuthzConfigError);
          expect((err as Error).message).to.match(/recursive query \(withRecursive\(\)\)/);
          expect(plan.callCount).to.equal(0);
          expect(executed.callCount).to.equal(0);
        });

        for (const [name, mark] of Object.entries(recursiveMarks)) {
          it(`.${name}() after withRecursive() is refused at the call`, () => {
            expect(() => mark(Node.query().where('id', 'n1').withRecursive('parent_id', 'id'))).to.throw(AuthzConfigError, /recursive query/);
          });

          it(`.${name}() before withRecursive() is refused when the query runs`, async () => {
            const err = await outcome(() => mark(Node.query()).where('id', 'n1').withRecursive('parent_id', 'id'));
            expect(err).to.be.instanceOf(AuthzConfigError);
            expect((err as Error).message).to.match(/recursive query/);
            expect(executed.callCount).to.equal(0);
          });
        }

        it('.unscoped() reads the whole tree', async () => {
          expect(await outcome(() => Node.query().unscoped('tree export').where('id', 'n1').withRecursive('parent_id', 'id'))).to.deep.equal(['n1', 'n2', 'n3', 'n4']);
        });
      });
    });
  }
});
