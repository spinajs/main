/* eslint-disable prettier/prettier */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { DI } from '@spinajs/di';
import { BelongsTo, Connection, HasManyToMany, Model, ModelBase, Primary, QueryMiddleware, SelectQueryBuilder, SoftDelete, ValueConverter, extractModelDescriptor } from '@spinajs/orm';
import type { QueryBuilder, Relation, SingleRelation } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DateTime } from 'luxon';
import 'mocha';
import { db } from './common.js';
import { bootUow, registerUowConnection, UowAltOwner, UowAltTarget, UowBinLink, UowBinOwner, UowBinTarget, UowClient, UowOrder, UowOrderItem, UowOrderTag, UowTag } from './uowFixture.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

/** Not idempotent on the database form: a key read raw must go through fromDB before whereIn() converts it again. */
class ReversedDigits extends ValueConverter {
  public toDB(value: unknown): unknown {
    return Number(String(value).split('').reverse().join(''));
  }

  public fromDB(value: unknown): unknown {
    return Number(String(value).split('').reverse().join(''));
  }
}

@Connection('sqlite')
@Model('sp_rev_target')
class SpRevTarget extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('sp_rev_owner')
class SpRevOwner extends ModelBase {
  @Primary()
  public Id: number;

  public target_id: number;

  @BelongsTo(SpRevTarget, 'target_id', 'Id')
  public Target: SingleRelation<SpRevTarget>;
}

@Connection('sqlite')
@Model('sp_revm_tag')
class SpRevmTag extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;
}

@Connection('sqlite')
@Model('sp_revm_link')
class SpRevmLink extends ModelBase {
  @Primary()
  public Id: number;

  public owner_id: number;

  public tag_id: number;
}

@Connection('sqlite')
@Model('sp_revm_owner')
class SpRevmOwner extends ModelBase {
  @Primary()
  public Id: number;

  @HasManyToMany(SpRevmLink, SpRevmTag, { targetModelPKey: 'Id', sourceModelPKey: 'Id', junctionModelTargetPk: 'tag_id', junctionModelSourcePk: 'owner_id' })
  public Tags: Relation<SpRevmTag, SpRevmOwner>;
}

@Connection('sqlite')
@Model('sp_soft_target')
class SpSoftTarget extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  @SoftDelete()
  public DeletedAt: DateTime;
}

@Connection('sqlite')
@Model('sp_soft_owner')
class SpSoftOwner extends ModelBase {
  @Primary()
  public Id: number;

  public target_id: number;

  @SoftDelete()
  public DeletedAt: DateTime;

  @BelongsTo(SpSoftTarget, 'target_id', 'Id')
  public Target: SingleRelation<SpSoftTarget>;
}

/** What the stand-in scope does to one model's selects; a switch on the module, not state on a query. */
let scope: { model: unknown; confine: (query: SelectQueryBuilder) => void } | undefined;

/** Confines one model's selects at execution, the way tenancy-orm's row mode does. */
class ScopeStandIn extends QueryMiddleware {
  public afterQueryCreation(): void {
    // Nothing to do when a builder is created.
  }

  public beforeQueryExecution(query: QueryBuilder): void {
    if (scope !== undefined && query instanceof SelectQueryBuilder && query.Model === scope.model) scope.confine(query);
  }
}

describe('static Model.populate', function () {
  this.timeout(30000);

  before(() => registerUowConnection());
  beforeEach(async () => {
    await bootUow();
  });
  afterEach(() => DI.clearCache());

  beforeEach(async () => {
    await UowOrder.insert({ Total: 10 });
    await UowOrder.insert({ Total: 20 });
    await UowTag.insert({ Name: 'red' });
    await UowTag.insert({ Name: 'blue' });
    await UowTag.insert({ Name: 'green' });
    await UowOrderTag.insert({ order_id: 1, tag_id: 1 });
    await UowOrderTag.insert({ order_id: 1, tag_id: 2 });
    await UowOrderTag.insert({ order_id: 2, tag_id: 3 });
    await UowOrderItem.insert({ Sku: 'A', Qty: 1, order_id: 1 });
  });

  it('returns the linked target rows for a manyToMany relation', async () => {
    const result = await (UowOrder as any).populate('Tags', 1);

    expect(result).to.not.equal(undefined);
    expect(result.map((t: any) => t.Name).sort()).to.deep.equal(['blue', 'red']);
  });

  it('scopes a manyToMany populate to the given owner', async () => {
    const result = await (UowOrder as any).populate('Tags', 2);

    expect(result.map((t: any) => t.Name)).to.deep.equal(['green']);
  });

  it('accepts a model instance as the owner', async () => {
    const order = await UowOrder.where({ Id: 1 }).first();
    const result = await (UowOrder as any).populate('Tags', order);

    expect(result).to.have.length(2);
  });

  it('returns hydrated target models, not junction rows', async () => {
    const result = await (UowOrder as any).populate('Tags', 1);

    expect(result[0]).to.be.instanceOf(UowTag);
    expect(result[0].Id).to.be.a('number');
  });

  it('returns an empty array for an owner with no links', async () => {
    await UowOrder.insert({ Total: 30 });
    const result = await (UowOrder as any).populate('Tags', 3);

    expect(result).to.deep.equal([]);
  });

  it('still works for hasMany', async () => {
    const result = await (UowOrder as any).populate('Items', 1);

    expect(result.map((i: any) => i.Sku)).to.deep.equal(['A']);
  });

  it('returns the target row of a belongsTo', async () => {
    const result = await UowOrderItem.populate<typeof UowOrder>('Order', 1);

    expect(result).to.have.length(1);
    expect(result[0]).to.be.instanceOf(UowOrder);
    expect(result[0].Total).to.equal(10);
  });

  it("joins a belongsTo on the relation's declared key, not the target's primary key", async () => {
    await UowAltTarget.insert({ Code: 'X', Label: 'x' });
    await UowAltTarget.insert({ Code: 'Y', Label: 'y' });
    await UowAltOwner.insert({ target_code: 'Y' });

    expect((await UowAltOwner.populate<typeof UowAltTarget>('Target', 1)).map((t) => t.Label)).to.deep.equal(['y']);
  });

  it('returns no rows for a belongsTo owner whose foreign key is null', async () => {
    await UowOrderItem.insert({ Sku: 'B', Qty: 1 });

    expect(await UowOrderItem.populate<typeof UowOrder>('Order', 2)).to.deep.equal([]);
  });

  // Query middlewares (authz-orm access marks, tenancy) key their work off the builder's model.
  it('builds a belongsTo and a manyToMany populate on the target model', () => {
    const order = UowOrderItem.populate<typeof UowOrder>('Order', 1);
    const tags = UowOrder.populate<typeof UowTag>('Tags', 1);

    expect([order instanceof SelectQueryBuilder && order.Model, tags instanceof SelectQueryBuilder && tags.Model]).to.deep.equal([UowOrder, UowTag]);
  });

  describe('with the owner confined by a query middleware', () => {
    before(() => DI.register(ScopeStandIn).as(QueryMiddleware));
    after(() => DI.unregister(ScopeStandIn));
    afterEach(() => {
      scope = undefined;
    });

    it('gives no target for a belongsTo owner the scope hides', async () => {
      await UowOrderItem.insert({ Sku: 'C', Qty: 1, order_id: 2 });
      scope = { model: UowOrderItem, confine: (q) => { q.where('Sku', '!=', 'C'); } };

      expect(await UowOrderItem.populate<typeof UowOrder>('Order', 2)).to.deep.equal([]);
      expect(await UowOrderItem.populate<typeof UowOrder>('Order', 1)).to.have.length(1);
    });

    it('gives no target for a manyToMany owner the scope hides', async () => {
      scope = { model: UowOrder, confine: (q) => { q.where('Total', '<', 15); } };

      expect(await UowOrder.populate<typeof UowTag>('Tags', 2)).to.deep.equal([]);
      expect(await UowOrder.populate<typeof UowTag>('Tags', 1)).to.have.length(2);
    });

    it('does not return a target the scope hides', async () => {
      await UowOrderItem.insert({ Sku: 'C', Qty: 1, order_id: 2 });
      scope = { model: UowOrder, confine: (q) => { q.where('Total', '<', 15); } };

      expect(await UowOrderItem.populate<typeof UowOrder>('Order', 2)).to.deep.equal([]);
      expect((await UowOrderItem.populate<typeof UowOrder>('Order', 1)).map((o) => o.Total)).to.deep.equal([10]);

      scope = { model: UowTag, confine: (q) => { q.where('Name', '!=', 'blue'); } };

      expect((await UowOrder.populate<typeof UowTag>('Tags', 1)).map((t) => t.Name)).to.deep.equal(['red']);
    });

    it('reads the manyToMany links through a query of the junction model', async () => {
      scope = { model: UowOrderTag, confine: (q) => { q.where('tag_id', '!=', 2); } };

      expect((await UowOrder.populate<typeof UowTag>('Tags', 1)).map((t) => t.Name)).to.deep.equal(['red']);
    });

    it('takes the belongsTo key from a loaded owner instance without reading the owner again', async () => {
      await UowOrderItem.insert({ Sku: 'C', Qty: 1, order_id: 2 });
      const owner = await UowOrderItem.where({ Sku: 'C' }).firstOrFail();
      scope = { model: UowOrderItem, confine: (q) => { q.where('Sku', '!=', 'C'); } };

      expect((await UowOrderItem.populate<typeof UowOrder>('Order', owner)).map((o) => o.Total)).to.deep.equal([20]);
    });

    it('reads the owner when the instance does not carry the foreign key', async () => {
      await UowOrderItem.insert({ Sku: 'C', Qty: 1, order_id: 2 });
      const owner = await UowOrderItem.query().select('Id').where({ Sku: 'C' }).firstOrFail();
      expect((await UowOrderItem.populate<typeof UowOrder>('Order', owner)).map((o) => o.Total)).to.deep.equal([20]);
      scope = { model: UowOrderItem, confine: (q) => { q.where('Sku', '!=', 'C'); } };

      expect(await UowOrderItem.populate<typeof UowOrder>('Order', owner)).to.deep.equal([]);
    });
  });

  it('reads its keys as a sub-query when the outer statement runs', async () => {
    const sub = UowOrderItem.populate<typeof UowOrder>('Order', 1).clearColumns().select('Id');

    expect((await UowOrder.query().whereIn('Id', sub)).map((o) => o.Total)).to.deep.equal([10]);
  });

  // Every keyset page is a clone and reads the keys again.
  it('streams the target rows', async () => {
    const names: string[] = [];
    for await (const tag of UowOrder.populate<typeof UowTag>('Tags', 1).order('Id').stream({ batchSize: 1 })) names.push(tag.Name);

    expect(names.sort()).to.deep.equal(['blue', 'red']);
  });

  // Owner 1 -> target 1, owner 2 (deleted) -> target 2, owner 3 -> target 3 (deleted): without the soft-delete
  // filters of their own models, each populate below returns one target.
  describe('with soft-deleted owners and targets', () => {
    beforeEach(async () => {
      const sqlite = db().Connections.get('sqlite')!;
      await sqlite.schema().raw('CREATE TABLE sp_soft_target (Id INTEGER PRIMARY KEY, Name TEXT, DeletedAt TEXT NULL)');
      await sqlite.schema().raw('CREATE TABLE sp_soft_owner (Id INTEGER PRIMARY KEY, target_id INTEGER, DeletedAt TEXT NULL)');
      await db().reloadTableInfo();
      await sqlite.schema().raw("INSERT INTO sp_soft_target VALUES (1, 'kept', NULL), (2, 'of a deleted owner', NULL), (3, 'deleted', '2026-01-01 00:00:00')");
      await sqlite.schema().raw("INSERT INTO sp_soft_owner VALUES (1, 1, NULL), (2, 2, '2026-01-01 00:00:00'), (3, 3, NULL)");
    });

    it('gives no target for a soft-deleted owner and does not return a soft-deleted target', async () => {
      expect((await SpSoftOwner.populate<typeof SpSoftTarget>('Target', 1)).map((t) => t.Name)).to.deep.equal(['kept']);
      expect(await SpSoftOwner.populate<typeof SpSoftTarget>('Target', 2)).to.deep.equal([]);
      expect(await SpSoftOwner.populate<typeof SpSoftTarget>('Target', 3)).to.deep.equal([]);
    });
  });

  // The owner stores 21 for target 12; the target row is stored as 21 too. A key read raw (21) and converted again
  // by whereIn() becomes 12, which no target row holds.
  it('brings a key read raw to its model form before it filters the target', async () => {
    const sqlite = db().Connections.get('sqlite')!;
    await sqlite.schema().raw('CREATE TABLE sp_rev_target (Id INTEGER PRIMARY KEY, Name TEXT)');
    await sqlite.schema().raw('CREATE TABLE sp_rev_owner (Id INTEGER PRIMARY KEY, target_id INTEGER)');
    // A declared converter reaches a column only when its class is registered.
    DI.register(ReversedDigits).asSelf();
    extractModelDescriptor(SpRevTarget)!.Converters.set('Id', { Class: ReversedDigits });
    extractModelDescriptor(SpRevOwner)!.Converters.set('target_id', { Class: ReversedDigits });
    await db().reloadTableInfo();
    await sqlite.schema().raw("INSERT INTO sp_rev_target VALUES (21, 'reversed'), (12, 'raw')");
    await sqlite.schema().raw('INSERT INTO sp_rev_owner VALUES (1, 21)');
    try {
      expect((await SpRevOwner.populate<typeof SpRevTarget>('Target', 1)).map((t) => t.Name)).to.deep.equal(['reversed']);
    } finally {
      extractModelDescriptor(SpRevTarget)!.Converters.delete('Id');
      extractModelDescriptor(SpRevOwner)!.Converters.delete('target_id');
      DI.unregister(ReversedDigits);
    }
  });

  // The link stores 21 for tag 12, and the tag row is stored as 21 too: a junction key read raw (21) and converted
  // again by whereIn() becomes 12, which no tag row holds.
  it('brings a junction key read raw to its model form before it filters the target', async () => {
    const sqlite = db().Connections.get('sqlite')!;
    await sqlite.schema().raw('CREATE TABLE sp_revm_tag (Id INTEGER PRIMARY KEY, Name TEXT)');
    await sqlite.schema().raw('CREATE TABLE sp_revm_link (Id INTEGER PRIMARY KEY, owner_id INTEGER, tag_id INTEGER)');
    await sqlite.schema().raw('CREATE TABLE sp_revm_owner (Id INTEGER PRIMARY KEY)');
    DI.register(ReversedDigits).asSelf();
    extractModelDescriptor(SpRevmTag)!.Converters.set('Id', { Class: ReversedDigits });
    extractModelDescriptor(SpRevmLink)!.Converters.set('tag_id', { Class: ReversedDigits });
    await db().reloadTableInfo();
    await sqlite.schema().raw("INSERT INTO sp_revm_tag VALUES (21, 'reversed'), (12, 'raw')");
    await sqlite.schema().raw('INSERT INTO sp_revm_owner VALUES (1)');
    await sqlite.schema().raw('INSERT INTO sp_revm_link VALUES (1, 1, 21)');
    try {
      expect((await SpRevmOwner.populate<typeof SpRevmTag>('Tags', 1)).map((t) => t.Name)).to.deep.equal(['reversed']);
    } finally {
      extractModelDescriptor(SpRevmTag)!.Converters.delete('Id');
      extractModelDescriptor(SpRevmLink)!.Converters.delete('tag_id');
      DI.unregister(ReversedDigits);
    }
  });

  describe('with keys stored through a converter', () => {
    const red = '9b2f3a4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
    const blue = '1a2b3c4d-5e6f-4a1b-9c2d-3e4f5a6b7c8d';

    beforeEach(async () => {
      await UowBinTarget.insert({ Id: red, Name: 'red' });
      await UowBinTarget.insert({ Id: blue, Name: 'blue' });
      await UowBinOwner.insert({ target_id: blue });
      await UowBinLink.insert({ owner_id: 1, target_id: red });
      await UowBinLink.insert({ owner_id: 1, target_id: blue });
    });

    it('returns the target row of a belongsTo', async () => {
      expect((await UowBinOwner.populate<typeof UowBinTarget>('Target', 1)).map((t) => t.Name)).to.deep.equal(['blue']);
    });

    it('returns the target rows of a manyToMany', async () => {
      expect((await UowBinOwner.populate<typeof UowBinTarget>('Targets', 1)).map((t) => t.Name).sort()).to.deep.equal(['blue', 'red']);
    });
  });

  // Order item 1 belongs to order 1; order 1 links tags 1 and 2. Order 2 and tag 3 are rows the caller's OR would add.
  it("keeps a caller's orWhere() inside the owner's keys", async () => {
    const item = (await UowOrderItem.query().where('Id', 1).first()) as UowOrderItem;

    expect((await UowOrderItem.populate<typeof UowOrder>('Order', 1).where('Id', 2).orWhere('Id', 99)).map((o) => o.Id)).to.deep.equal([]);
    expect((await UowOrderItem.populate<typeof UowOrder>('Order', item).where('Id', 99).orWhere('Id', 2)).map((o) => o.Id)).to.deep.equal([]);
    expect((await UowOrder.populate<typeof UowTag>('Tags', 1).where('Id', 3).orWhere('Id', 99)).map((t) => t.Id)).to.deep.equal([]);
  });

  it('throws for an unknown relation', () => {
    expect(() => (UowOrder as any).populate('Nope', 1)).to.throw(/relation/i);
  });
});

// Source, junction and target keys all differ, so a target hydrated from the wrong row shows (tests of #1709):
// clients 1 acme, 2 globex; orders 1, 2 -> client 2, order 3 -> client 1; tags 1 red, 2 blue, 3 green;
// junction rows 1 (order 1, tag 3), 2 (order 1, tag 1), 3 (order 2, tag 2).
describe('static Model.populate hydrates the target from its own row', function () {
  this.timeout(30000);

  before(() => registerUowConnection());
  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'acme' });
    await UowClient.insert({ Name: 'globex' });
    for (const client_id of [2, 2, 1]) {
      await UowOrder.insert({ Total: 10, client_id });
    }
    for (const Name of ['red', 'blue', 'green']) {
      await UowTag.insert({ Name });
    }
    for (const [order_id, tag_id] of [[1, 3], [1, 1], [2, 2]]) {
      await UowOrderTag.insert({ order_id, tag_id });
    }
  });
  afterEach(() => DI.clearCache());

  const keyAndName = (rows: ReadonlyArray<{ Id: number; Name: string }>) => rows.map((r) => [r.Id, r.Name]).sort((a, b) => Number(a[0]) - Number(b[0]));

  it('a belongsTo', async () => {
    expect(keyAndName(await UowOrder.populate<typeof UowClient>('Client', 1))).to.deep.equal([[2, 'globex']]);
    expect(keyAndName(await UowOrder.populate<typeof UowClient>('Client', 3))).to.deep.equal([[1, 'acme']]);
  });

  it('a hasMany', async () => {
    const orders = await UowClient.populate<typeof UowOrder>('Orders', 1);
    expect(orders.map((o) => [o.Id, o.client_id])).to.deep.equal([[3, 1]]);
  });

  it('a manyToMany', async () => {
    expect(keyAndName(await UowOrder.populate<typeof UowTag>('Tags', 1))).to.deep.equal([
      [1, 'red'],
      [3, 'green'],
    ]);
    expect(keyAndName(await UowOrder.populate<typeof UowTag>('Tags', 2))).to.deep.equal([[2, 'blue']]);
  });
});
