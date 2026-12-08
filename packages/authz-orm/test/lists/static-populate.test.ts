import * as chai from 'chai';
import 'mocha';
import sinon from 'sinon';

import { AuthzConfigError, DecisionAudit, TRUE, authzStorage, runWithPrincipal } from '@spinajs/authz';
import type { AccessPlan, Decision, Principal, ResourceFilter } from '@spinajs/authz';
import { RecordingAudit, testHost } from '@spinajs/authz-testing';
import { BelongsTo, HasManyToMany, ModelBase, Relation, SingleRelation } from '@spinajs/orm';

import { AccessResource, PlanTermCompiler } from '../../src/index.js';
import { TestDb } from '../support/db.js';
import { createAncestorTable, dropAncestorTable } from '../support/ancestors.js';
import { FlagTerm } from '../support/flag-term.js';

const expect = chai.expect;

const alice: Principal = { type: 'user', id: 'alice', authenticated: true, source: 'test', attributes: {} };
const green: AccessPlan = { kind: 'filter', permit: [{ op: 'test.flag', args: { flag: 'green' } }], deny: [] };

// Builders are thenables, not Promises.
type Q = PromiseLike<ModelBase[]> & { accessible(p: string): Q };
type M = Omit<typeof ModelBase, 'populate' | 'get'> & { populate(relation: string, owner: string | ModelBase): Q; get(pk: string): Promise<ModelBase> };

const GREEN_INVOICES: ResourceFilter = { op: 'cmp', field: 'flag', cmp: 'eq', value: 'green' };
const decided = (residual: ResourceFilter) => ({ allowed: true, permission: 'invoice:read', resource: { type: 'invoice', id: 'i1' }, residual }) as unknown as Decision;
const inRoute = <T>(decision: Decision, fn: () => PromiseLike<T>) => authzStorage().run({ Principal: alice, AuthzDecision: decision }, async () => fn());

const ids = (rows: ModelBase[]) => rows.map((r) => String((r as unknown as { id: unknown }).id)).sort();

describe('.accessible() on a static Model.populate()', function () {
  this.timeout(60000);
  let db: TestDb;
  let plan: sinon.SinonStub;
  const undo: (() => void)[] = [];
  let Invoice: M;

  before(async () => {
    db = await TestDb.open({ postgres: false });
  });

  after(async () => {
    await db?.close();
  });

  beforeEach(async () => {
    undo.push(testHost.registerInRoot(PlanTermCompiler, FlagTerm), testHost.registerInRoot(DecisionAudit, testHost.instance(new RecordingAudit())));
    const service = await (await testHost.domains()).service('root');
    plan = sinon.stub(service, 'accessPlan').resolves(green);
    await createAncestorTable(db, 'sqlite');
    const Customer = await db.define({
      name: 'Customer',
      columns: { flag: 'TEXT' },
      rows: [
        { id: 'c1', flag: 'green' },
        { id: 'c2', flag: 'red' },
      ],
      decorate: (c) => AccessResource('customer')(c),
    });
    const Tag = await db.define({
      name: 'Tag',
      columns: { flag: 'TEXT' },
      rows: [
        { id: 't1', flag: 'green' },
        { id: 't2', flag: 'red' },
      ],
      decorate: (c) => AccessResource('tag')(c),
    });
    const InvoiceTag = await db.define({
      name: 'InvoiceTag',
      columns: { invoice_id: 'TEXT', tag_id: 'TEXT' },
      rows: [
        { id: 'j1', invoice_id: 'i1', tag_id: 't1' },
        { id: 'j2', invoice_id: 'i1', tag_id: 't2' },
        { id: 'j3', invoice_id: 'i2', tag_id: 't1' },
      ],
    });
    class InvoiceLinks extends ModelBase {
      @BelongsTo(Customer, 'customer_id', 'id')
      public customer!: SingleRelation<ModelBase>;

      @HasManyToMany(InvoiceTag, Tag, { targetModelPKey: 'id', sourceModelPKey: 'id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'invoice_id' })
      public tags!: Relation<ModelBase, ModelBase>;
    }
    // Each invoice's own flag is the opposite of its customer's, so the source model's policy gives the opposite rows.
    Invoice = await db.define({
      base: InvoiceLinks,
      name: 'Invoice',
      columns: { flag: 'TEXT', customer_id: 'TEXT' },
      rows: [
        { id: 'i1', flag: 'red', customer_id: 'c1' },
        { id: 'i2', flag: 'green', customer_id: 'c2' },
      ],
      decorate: (c) => AccessResource('invoice')(c),
    });
  });

  afterEach(async () => {
    sinon.restore();
    for (const fn of undo.splice(0).reverse()) fn();
    await testHost.resetRoot();
    await db.clear();
    await dropAncestorTable(db, 'sqlite');
  });

  const as = <T>(fn: () => PromiseLike<T>) => runWithPrincipal(alice, async () => fn());

  it("filters a belongsTo by the target's policy", async () => {
    expect(ids(await as(() => Invoice.populate('customer', 'i1').accessible('customer:read')))).to.deep.equal(['c1']);
    expect(plan.firstCall.args.slice(0, 3)).to.deep.equal([alice, 'customer:read', 'customer']);
  });

  it('returns no row of a customer the principal may not read', async () => {
    expect(await as(() => Invoice.populate('customer', 'i2').accessible('customer:read'))).to.deep.equal([]);
  });

  it("filters a many-to-many by the target's policy", async () => {
    expect(ids(await as(() => Invoice.populate('tags', 'i1').accessible('tag:read')))).to.deep.equal(['t1']);
    expect(plan.firstCall.args.slice(0, 3)).to.deep.equal([alice, 'tag:read', 'tag']);
  });

  describe('in a route, with the runtime guard on', () => {
    beforeEach(() => testHost.config().set(['process', 'env', 'APP_ENV'], 'test'));
    afterEach(() => testHost.config().unset(['process', 'env', 'APP_ENV']));

    // The owner is read by its own query, a single-object load the route's decision must cover.
    it('gives no target when the decision on the owner is conditional', async () => {
      const err = await inRoute(decided(GREEN_INVOICES), () => Invoice.populate('customer', 'i1').accessible('customer:read')).then(
        () => undefined,
        (e: unknown) => e,
      );

      expect(err).to.be.instanceOf(AuthzConfigError);
      expect((err as Error).message).to.include('Invoice');
    });

    // One key read for the target would make it look like a single-object load if the guard saw it.
    it('refuses an unmarked target query that one key would narrow, before anything is sent', async () => {
      const executed = sinon.spy(db.driver('sqlite'), 'execute');
      const refusal = (fn: () => PromiseLike<unknown>) => as(fn).then(
        (rows: unknown) => rows,
        (e: unknown) => e,
      );

      const belongsTo = await refusal(() => Invoice.populate('customer', 'i1'));
      const oneLink = await refusal(() => Invoice.populate('tags', 'i2'));
      const owner = await Invoice.get('i1');
      executed.resetHistory();
      const instance = await refusal(() => Invoice.populate('customer', owner));

      expect(belongsTo, 'belongsTo').to.be.instanceOf(AuthzConfigError);
      expect(instance, 'belongsTo of a loaded owner instance').to.be.instanceOf(AuthzConfigError);
      expect(oneLink, 'manyToMany with one link').to.be.instanceOf(AuthzConfigError);
      expect(executed.callCount).to.equal(0);
    });

    it('reads the target of a loaded owner instance without reading the owner again', async () => {
      const owner = await Invoice.get('i1');

      expect(ids(await inRoute(decided(GREEN_INVOICES), () => Invoice.populate('customer', owner).accessible('customer:read')))).to.deep.equal(['c1']);
    });

    // One target key is a single-object load, so two tags are needed for the guard to ask for a mark.
    it('refuses the target query without a mark', async () => {
      const err = await as(() => Invoice.populate('tags', 'i1')).then(
        () => undefined,
        (e: unknown) => e,
      );

      expect(err).to.be.instanceOf(AuthzConfigError);
      expect((err as Error).message).to.include('Tag');
    });

    it('reads the target when the decision on the owner is unconditional', async () => {
      expect(ids(await inRoute(decided(TRUE), () => Invoice.populate('customer', 'i1').accessible('customer:read')))).to.deep.equal(['c1']);
    });
  });
});
