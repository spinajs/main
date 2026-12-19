import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';
import { DI } from '@spinajs/di';
import { Connection, ConnectionSessionSettings, executedStatements, Model, ModelBase, populatedFrom, Primary, Query, QueryMiddleware, QueryResultCache, RawQuery, ReplicaRouter, SelectQueryBuilder, setStatementRecording } from '@spinajs/orm';
import type { ICompilerOutput, IQueryJoin, QueryBuilder, ResultCacheMiss, SessionSettings } from '@spinajs/orm';
import { SqliteOrmDriver } from '../src/index.js';
import { db, migrations } from './common.js';
import { bootUow, registerUowConnection, UowClient, UowOrder, UowOrderItem } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

interface ILookup {
  query: SelectQueryBuilder;
  compiled: ICompilerOutput;
}

const events: string[] = [];
const lookups: ILookup[] = [];
const stored: unknown[][] = [];
const joinBuilds: boolean[] = [];
let answer: (query: SelectQueryBuilder) => unknown[] | undefined = () => undefined;
let tenantSetting: SessionSettings | undefined;

class TenantSetting extends ConnectionSessionSettings {
  public async settings(): Promise<SessionSettings | undefined> {
    return tenantSetting;
  }
}

let keepRows = true;

class RecordingResultCache extends QueryResultCache {
  public async lookup(query: SelectQueryBuilder, compiled: ICompilerOutput): Promise<unknown[] | ResultCacheMiss | undefined> {
    events.push('lookup');
    lookups.push({ query, compiled });
    const rows = answer(query);
    if (rows !== undefined || !keepRows) {
      return rows;
    }

    return {
      store: async (driverRows: unknown[]) => {
        events.push('store');
        stored.push(structuredClone(driverRows));
      },
    };
  }
}

class StatementProbe extends QueryMiddleware {
  public afterQueryCreation(): void {}

  public beforeQueryExecution(): void {
    events.push('before');
  }

  public afterQueryExecution(_query: QueryBuilder, result: unknown): void {
    events.push(Array.isArray(result) ? `after:${result.length}` : 'after:write');
  }

  public onJoin(join: IQueryJoin): void {
    joinBuilds.push(join.executing);
  }
}

function sqlite(): SqliteOrmDriver {
  const driver = db().Connections.get('sqlite');
  if (!(driver instanceof SqliteOrmDriver)) {
    throw new Error('the sqlite connection is not open');
  }

  return driver;
}

/** A model's static query is typed by its interface (`model.ts:522`); these tests call members of the class. */
function sel<Q extends object>(query: Q): Q & SelectQueryBuilder {
  if (!(query instanceof SelectQueryBuilder)) {
    throw new Error('not a select builder');
  }

  return query;
}

/** `uow_client` with its orders loaded by a `@Query` relation: a select its callback builds, with no owner. */
@Connection('sqlite')
@Model('uow_client')
class QueriedClient extends ModelBase {
  @Primary()
  public Id: number;

  public Name: string;

  @Query<QueriedClient, UowOrder>(
    (clients) => UowOrder.query().whereIn('client_id', clients.map((c) => c.Id)),
    (owner, orders) => orders.filter((o) => o.client_id === owner.Id),
  )
  public OrdersByQuery: UowOrder[];
}

describe('QueryResultCache: none registered', function () {
  this.timeout(10000);

  before(() => registerUowConnection());

  beforeEach(async () => {
    await bootUow();
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('consults nothing and runs each select once on the driver', async () => {
    await UowClient.insert({ Name: 'ann' });
    const onDb = sinon.spy(sqlite(), 'executeOnDb');

    const clients: UowClient[] = await UowClient.where('Name', 'ann');

    expect(DI.get(QueryResultCache)).to.eq(undefined);
    expect(clients.map((c) => c.Name)).to.deep.equal(['ann']);
    expect(onDb.callCount).to.eq(1);
  });
});

describe('QueryResultCache: the port in the select path', function () {
  this.timeout(10000);

  before(() => {
    registerUowConnection();
    DI.register(RecordingResultCache).as(QueryResultCache);
    DI.register(StatementProbe).as(QueryMiddleware);
    DI.register(TenantSetting).as(ConnectionSessionSettings);
  });

  after(() => {
    DI.unregister(RecordingResultCache);
    DI.unregister(StatementProbe);
    DI.unregister(TenantSetting);
  });

  beforeEach(async () => {
    await bootUow();
    await UowClient.insert({ Name: 'ann' });
    await UowClient.insert({ Name: 'bob' });
    await UowOrder.insert({ Total: 10, client_id: 1 });
    events.length = 0;
    lookups.length = 0;
    stored.length = 0;
    answer = () => undefined;
    keepRows = true;
  });

  afterEach(() => {
    sinon.restore();
    DI.clearCache();
  });

  it('is the registered implementation, resolved when the Orm boots', () => {
    expect(DI.get(QueryResultCache)).to.be.instanceOf(RecordingResultCache);
  });

  it('is asked after every before hook and stores before every after hook', async () => {
    const clients: UowClient[] = await UowClient.query();

    expect(clients).to.have.length(2);
    expect(events).to.deep.equal(['before', 'lookup', 'store', 'after:2']);
    expect(stored).to.have.length(1);
    expect(stored[0]).to.have.length(2);
  });

  it('runs the driver and hands the rows to nobody when the lookup answers undefined', async () => {
    keepRows = false;
    const clients: UowClient[] = await UowClient.query();

    expect(clients).to.have.length(2);
    expect(events).to.deep.equal(['before', 'lookup', 'after:2']);
    expect(stored).to.have.length(0);
  });

  it('fails a select the driver answered when the miss throws', async () => {
    const failing: ResultCacheMiss = {
      store: async () => {
        throw new Error('cannot keep these rows');
      },
    };
    sinon.stub(RecordingResultCache.prototype, 'lookup').resolves(failing);

    await expect(UowClient.query()).to.be.rejectedWith('cannot keep these rows');
  });

  // The miss lives in that one execution: nothing keeps it for a later select.
  it('hands a miss nothing when the driver throws, and the next select stores only its own rows', async () => {
    const failing = sqlite().select().from('uow_no_such_table');

    await expect(failing).to.be.rejectedWith(/no such table/);
    expect(events).to.deep.equal(['before', 'lookup']);
    expect(stored).to.have.length(0);

    const rows: unknown[] = await sqlite().select().from('uow_client').asRaw<unknown[]>();
    expect(rows).to.have.length(2);
    expect(stored).to.deep.equal([rows]);
  });

  it('hands the driver the statement it compiled for the lookup', async () => {
    const onDb = sinon.spy(sqlite(), 'executeOnDb');

    await UowClient.where('Name', 'ann');

    expect(lookups).to.have.length(1);
    expect(onDb.callCount).to.eq(1);
    expect(onDb.firstCall.args[0]).to.eq(lookups[0].compiled.expression);
    expect(onDb.firstCall.args[1]).to.eq(lookups[0].compiled.bindings);
  });

  it('serves a hit without the driver, through the after hooks and hydration', async () => {
    answer = () => [{ Id: 7, Name: 'cached' }];
    const onDb = sinon.spy(sqlite(), 'executeOnDb');

    const clients: UowClient[] = await UowClient.where('Name', 'ann');

    expect(onDb.called).to.eq(false);
    expect(clients).to.have.length(1);
    expect(clients[0]).to.be.instanceOf(UowClient);
    expect(clients[0].Name).to.eq('cached');
    expect(clients[0].IsDirty).to.eq(false);
    expect(events).to.deep.equal(['before', 'lookup', 'after:1']);
  });

  it('unwraps first() and keeps asRaw() rows raw on a hit', async () => {
    answer = () => [{ count: 5 }];
    expect(await sel(UowClient.query()).selectCount()).to.eq(5);

    answer = () => [{ Id: 9, Name: 'raw' }];
    const rows: unknown[] = await sqlite().select().from('uow_client').asRaw<unknown[]>();

    expect(rows).to.deep.equal([{ Id: 9, Name: 'raw' }]);
    expect(lookups).to.have.length(2);
  });

  it('never consults the cache for a stream or a locking read', async () => {
    const stream: AsyncIterable<UowClient> = sel(UowClient.query()).orderBy('Id').stream({ batchSize: 1 });
    const names: string[] = [];
    for await (const client of stream) {
      names.push(client.Name);
    }

    await sel(UowClient.query()).forUpdate();

    expect(names).to.deep.equal(['ann', 'bob']);
    expect(lookups).to.have.length(0);
  });

  it('never consults the cache for an insert, an update or a delete', async () => {
    await UowClient.insert({ Name: 'cyd' });
    await UowClient.update({ Name: 'dee' }).where('Id', 3);
    await UowClient.destroy(3);

    expect(lookups).to.have.length(0);
  });

  // The write capture reads the keys of an update this way (orm/src/capture/keys.ts:121): it must see the committed rows.
  it('never consults the cache for a select that asked for the primary', async () => {
    const onDb = sinon.spy(sqlite(), 'executeOnDb');

    await sel(UowClient.query()).onPrimary();

    expect(onDb.callCount).to.eq(1);
    expect(lookups).to.have.length(0);
  });

  // A cached answer would hide the transaction's own uncommitted writes or predate its snapshot.
  it('never consults the cache for a select inside a transaction, and does outside it', async () => {
    answer = (query) => (query.Table === 'uow_client' ? [] : undefined);
    let inside: string[] = [];

    await sqlite().transaction(async () => {
      await UowClient.insert({ Name: 'zed' });
      const clients: UowClient[] = await UowClient.where('Name', 'zed');
      inside = clients.map((c) => c.Name);
    });

    expect(inside).to.deep.equal(['zed']);
    expect(lookups).to.have.length(0);

    const outside: UowClient[] = await UowClient.where('Name', 'zed');
    expect(outside).to.have.length(0);
    expect(lookups.map((l) => l.query.Table)).to.deep.equal(['uow_client']);
  });

  it('never consults the cache for a select without a model inside a transaction', async () => {
    await sqlite().transaction(async () => {
      await sqlite().select().from('uow_client').asRaw<unknown[]>();
    });

    expect(lookups).to.have.length(0);
  });

  it('consults the cache for a select of an afterCommit callback, which runs once the transaction ended', async () => {
    let found = -1;

    await sqlite().transaction(async () => {
      await UowClient.insert({ Name: 'zed' });
      await sqlite().Transactions.afterCommit(async () => {
        const clients: UowClient[] = await UowClient.where('Name', 'zed');
        found = clients.length;
      });
    });

    expect(found).to.eq(1);
    expect(lookups.map((l) => l.query.Table)).to.deep.equal(['uow_client']);
  });

  // A migration reads the primary and must see the schema it is changing.
  it('never consults the cache for a select of a migration run', async () => {
    const onDb = sinon.spy(sqlite(), 'executeOnDb');

    await (await migrations()).up();

    expect(onDb.called).to.eq(true);
    expect(lookups).to.have.length(0);
  });

  it('runs the select on the primary when the lookup asks for it', async () => {
    const pick = sinon.spy(DI.resolve(ReplicaRouter), 'pick');

    await UowClient.query();
    expect(pick.callCount).to.eq(1);

    answer = (query) => {
      query.onPrimary();
      return undefined;
    };
    await UowClient.query();

    expect(pick.callCount).to.eq(1);
  });

  it('aborts the statement when the lookup throws', async () => {
    answer = () => {
      throw new Error('cannot describe this statement');
    };
    const onDb = sinon.spy(sqlite(), 'executeOnDb');

    await expect(UowClient.query()).to.be.rejectedWith('cannot describe this statement');

    expect(onDb.called).to.eq(false);
    expect(events).to.deep.equal(['before', 'lookup']);
  });

  // The kept compile is the one the driver runs: a middleware that refuses a join only in an execution must see it as one.
  it('builds the statement it keeps as the compile of an execution', async () => {
    joinBuilds.length = 0;

    const orders: UowOrder[] = await sel(UowOrder.query()).innerJoin('Client');

    expect(orders).to.have.length(1);
    expect(joinBuilds).to.deep.equal([true]);
  });

  it('reports the raw SQL of the statement it kept to the statement record', async () => {
    setStatementRecording(true);
    try {
      const raw = sel(UowClient.query()).where(RawQuery.create('Id > ?', [0]));
      const plain = sel(UowClient.query()).where('Id', 1);
      await raw;
      await plain;

      expect(executedStatements(raw).map((s) => s.rawSql)).to.deep.equal([true]);
      expect(executedStatements(plain).map((s) => s.rawSql)).to.deep.equal([false]);
    } finally {
      setStatementRecording(false);
    }
  });

  it('runs a populate as a select of its own that knows its parent', async () => {
    const parent = sel(UowClient.query()).populate('Orders');
    const clients: UowClient[] = await parent;

    expect(clients[0].Orders.length).to.eq(1);
    expect(lookups.map((l) => l.query.Table)).to.deep.equal(['uow_client', 'uow_order']);
    expect(populatedFrom(lookups[0].query)).to.eq(undefined);
    expect(populatedFrom(lookups[1].query)).to.eq(parent);
  });

  it('reads the session settings a statement would run with', async () => {
    expect(await sqlite().Transactions.sessionSettings()).to.eq(undefined);

    tenantSetting = { 'app.tenant': 't1' };
    try {
      expect(await sqlite().Transactions.sessionSettings()).to.deep.equal({ 'app.tenant': 't1' });
    } finally {
      tenantSetting = undefined;
    }
  });

  // The caller asked for the committed rows of the graph it loads, not of its first select only.
  it('never consults the cache for the populate of a select that asked for the primary', async () => {
    const clients: UowClient[] = await sel(UowClient.query()).onPrimary().populate('Orders');

    expect(clients[0].Orders.length).to.eq(1);
    expect(lookups).to.have.length(0);
  });

  it('never consults the cache for the populate of a locking read', async () => {
    const clients: UowClient[] = await sel(UowClient.query()).forUpdate().populate('Orders');

    expect(clients[0].Orders.length).to.eq(1);
    expect(lookups).to.have.length(0);
  });

  // A to-one populate is a join: its query never runs, so the walk goes past it to the select that asked.
  it('walks a populate nested in a to-one populate up to the select that asked for the primary', async () => {
    const onDb = sinon.spy(sqlite(), 'executeOnDb');

    const routed: UowOrder[] = await sel(UowOrder.query()).populate('Client.Orders');
    expect(lookups.map((l) => l.query.Table)).to.deep.equal(['uow_order', 'uow_order']);

    lookups.length = 0;
    const primary: UowOrder[] = await sel(UowOrder.query()).onPrimary().populate('Client.Orders');

    expect([routed.length, primary.length]).to.deep.equal([1, 1]);
    expect(onDb.callCount).to.eq(4);
    expect(lookups).to.have.length(0);
  });

  // A cache's replica guard calls onPrimary() inside lookup on a miss: that reads the primary once and caches as usual.
  it('consults the cache for the populate of a select whose lookup asked for the primary', async () => {
    answer = (query) => {
      if (query.Table === 'uow_client') {
        query.onPrimary();
      }
      return undefined;
    };

    const clients: UowClient[] = await sel(UowClient.query()).populate('Orders');

    expect(clients[0].Orders.length).to.eq(1);
    expect(lookups.map((l) => l.query.Table)).to.deep.equal(['uow_client', 'uow_order']);
  });

  // The clone shares the original's compiled relations, so the walk up the owners reaches the original, not the clone.
  it('never consults the cache for the populates of a clone that asked for the primary after its original ran', async () => {
    const original = sel(UowClient.query()).populate('Orders');
    await original;
    lookups.length = 0;

    const clients: UowClient[] = await original.clone().onPrimary();

    expect(clients[0].Orders.length).to.eq(1);
    expect(lookups).to.have.length(0);
  });

  it('never consults the cache for the select a query relation builds below a select that asked for the primary', async () => {
    const routed: QueriedClient[] = await sel(QueriedClient.query()).populate('OrdersByQuery');
    expect(lookups.map((l) => l.query.Table)).to.deep.equal(['uow_client', 'uow_order']);

    lookups.length = 0;
    const primary: QueriedClient[] = await sel(QueriedClient.query()).onPrimary().populate('OrdersByQuery');

    expect([routed[0].OrdersByQuery.length, primary[0].OrdersByQuery.length]).to.deep.equal([1, 1]);
    expect(lookups).to.have.length(0);
  });

  it('never consults the cache for the select a query relation builds below a locking read', async () => {
    const clients: QueriedClient[] = await sel(QueriedClient.query()).forUpdate().populate('OrdersByQuery');

    expect(clients[0].OrdersByQuery.length).to.eq(1);
    expect(lookups).to.have.length(0);
  });

  // The nested populate's own relation loads must not reset the flag its parent's scope set.
  it('never consults the cache two levels below the populates of a clone that asked for the primary after its original ran', async () => {
    await UowOrderItem.insert({ Sku: 'a', Qty: 1, order_id: 1 });
    const original = sel(UowClient.query()).populate('Orders.Items');
    await original;
    lookups.length = 0;

    const clients: UowClient[] = await original.clone().onPrimary();

    expect(clients[0].Orders[0].Items.length).to.eq(1);
    expect(lookups).to.have.length(0);
  });
});
