import { DI, NewInstance } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { useTestApp } from '@spinajs/testing';
import * as chai from 'chai';
import 'mocha';
import * as sinon from 'sinon';

import { Connection, Model } from '../src/decorators.js';
import { QueryMethod } from '../src/enums.js';
import { ModelBase } from '../src/model.js';
import { InsertQueryBuilder, QueryMiddleware, SelectQueryBuilder, TruncateTableQueryBuilder, createQuery, forQueries } from '../src/index.js';
import type { IBuilder, IQueryTarget, IQueryTargetFilter, QueryBuilder } from '../src/index.js';
import { Orm } from '../src/orm.js';
import type { OrmDriver } from '../src/driver.js';
import { FakeSqliteDriver, ormApp, registerRelationHydrators } from './misc.js';
import { Model1 } from './mocks/models/Model1.js';
import { Model3 } from './mocks/models/Model3.js';
import '../src/bootstrap.js';
import '@spinajs/log';

const expect = chai.expect;

@Connection('sqlite')
@Model('customer')
class Customer extends ModelBase {}

class VipCustomer extends Customer {}

@Connection('sqlite')
@Model('invoice')
class Invoice extends ModelBase {}

const target = (fields: Partial<IQueryTarget>): IQueryTarget => ({ model: undefined, table: undefined, method: undefined, ...fields });

describe('forQueries', () => {
  it('without fields matches every query, a raw one too', () => {
    const when = forQueries({});

    expect(when(target({ model: Customer, table: 'customer', method: QueryMethod.SELECT }))).to.eq(true);
    expect(when(target({}))).to.eq(true);
  });

  it('models match the listed model and its subclasses only', () => {
    const when = forQueries({ models: [Customer] });

    expect(when(target({ model: Customer }))).to.eq(true);
    expect(when(target({ model: VipCustomer }))).to.eq(true);
    expect(when(target({ model: Invoice }))).to.eq(false);
    expect(when(target({ table: 'customer' }))).to.eq(false);
  });

  it('models take a predicate', () => {
    const when = forQueries({ models: (model) => model.name.endsWith('Customer') });

    expect(when(target({ model: VipCustomer }))).to.eq(true);
    expect(when(target({ model: Invoice }))).to.eq(false);
    expect(when(target({}))).to.eq(false);
  });

  it('tables match the target table without case or schema', () => {
    const when = forQueries({ tables: ['customer'] });

    expect(when(target({ table: 'customer' }))).to.eq(true);
    expect(when(target({ table: 'main.customer' }))).to.eq(true);
    expect(when(target({ table: '"dbo"."Customer"' }))).to.eq(true);
    expect(when(target({ table: 'invoice' }))).to.eq(false);
  });

  it('tables fall back to the table of the model, and match nothing when neither is known', () => {
    const when = forQueries({ tables: ['customer'] });

    expect(when(target({ model: Customer }))).to.eq(true);
    expect(when(target({ model: Invoice }))).to.eq(false);
    expect(when(target({ model: Invoice, table: 'customer' }))).to.eq(true);
    expect(when(target({}))).to.eq(false);
  });

  it('methods match the listed query methods and no raw query', () => {
    const when = forQueries({ methods: [QueryMethod.SELECT, QueryMethod.TRUNCATE] });

    expect(when(target({ method: QueryMethod.SELECT }))).to.eq(true);
    expect(when(target({ method: QueryMethod.TRUNCATE }))).to.eq(true);
    expect(when(target({ method: QueryMethod.INSERT }))).to.eq(false);
    expect(when(target({ method: QueryMethod.SCHEMA }))).to.eq(false);
    expect(when(target({}))).to.eq(false);
  });

  it('all fields must match', () => {
    const when = forQueries({ models: [Customer], methods: [QueryMethod.SELECT] });

    expect(when(target({ model: Customer, method: QueryMethod.SELECT }))).to.eq(true);
    expect(when(target({ model: Customer, method: QueryMethod.DELETE }))).to.eq(false);
    expect(when(target({ model: Invoice, method: QueryMethod.SELECT }))).to.eq(false);
  });

  it('an empty list matches nothing', () => {
    expect(forQueries({ tables: [] })(target({ table: 'customer' }))).to.eq(false);
  });
});

const CALLS: string[] = [];
let built = 0;

@NewInstance()
class Targeted extends QueryMiddleware {
  constructor() {
    super();
    built += 1;
  }

  public afterQueryCreation(): void {
    CALLS.push('created:Targeted');
  }

  public beforeQueryExecution(): void {
    CALLS.push('before:Targeted');
  }
}

class Everywhere extends QueryMiddleware {}

class First extends QueryMiddleware {
  public order = 0;
}

class Middle extends QueryMiddleware {
  public order = 5;
}

class Last extends QueryMiddleware {
  public order = 10;
}

class MovesTable extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    query.setTable('TestTable3');
  }
}

class KeepsTable extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    query.setTable(query.Table);
  }
}

let resolves = 0;

// A new instance per resolved list, so the constructions count the resolves.
@NewInstance()
class CountsResolves extends QueryMiddleware {
  constructor() {
    super();
    resolves += 1;
  }
}

class OwnSelect<T = unknown> extends SelectQueryBuilder<T> {}

const middlewareNames = (query: Pick<IBuilder<unknown>, 'QueryMiddlewares'>) => query.QueryMiddlewares.map((m) => m.constructor.name);

describe('registered for a target', () => {
  useTestApp(() =>
    ormApp({
      register: (c) => registerRelationHydrators(c),
      resolve: [Orm],
    }),
  );

  const registered: Array<new () => QueryMiddleware> = [];
  const register = (type: new () => QueryMiddleware, filter?: IQueryTargetFilter) => {
    DI.register(type).as(QueryMiddleware, filter === undefined ? undefined : { when: forQueries(filter) });
    registered.push(type);
  };
  const driver = async (): Promise<OrmDriver> => {
    const connection = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (connection === undefined) throw new Error('the test configuration has no sqlite connection');
    return connection;
  };

  beforeEach(() => {
    CALLS.length = 0;
    built = 0;
    sinon.stub(FakeSqliteDriver.prototype, '_execute_for_test').returns(Promise.resolve([]));
  });

  afterEach(() => {
    sinon.restore();
    registered.splice(0).forEach((type) => DI.unregister(type));
  });

  it('a middleware registered for a model is built for and held by that model\'s queries only', () => {
    register(Targeted, { models: [Model1] });

    const own = Model1.where('Id', 1);
    const other = Model3.where('Id', 1);

    expect(middlewareNames(own)).to.include('Targeted');
    expect(middlewareNames(other)).to.not.include('Targeted');
    expect(built).to.eq(1);
    expect(CALLS).to.eql(['created:Targeted']);
  });

  it('a middleware registered for a query method is held by builders of that method only', async () => {
    register(Targeted, { methods: [QueryMethod.DELETE] });
    const connection = await driver();

    expect(middlewareNames(connection.del().from('TestTable1'))).to.include('Targeted');
    expect(middlewareNames(connection.select().from('TestTable1'))).to.not.include('Targeted');
  });

  it('a truncate builder reports its own query method', async () => {
    register(Targeted, { methods: [QueryMethod.TRUNCATE] });
    const connection = await driver();
    const truncate = connection.truncate('TestTable1');

    expect(truncate.QueryTarget.method).to.eq(QueryMethod.TRUNCATE);
    expect(middlewareNames(truncate)).to.include('Targeted');
    expect(middlewareNames(connection.del().from('TestTable1'))).to.not.include('Targeted');
  });

  it('from() resolves the middlewares registered for the new table, without afterQueryCreation', async () => {
    register(Targeted, { tables: ['TestTable1'] });
    const query = (await driver()).select();

    expect(middlewareNames(query)).to.not.include('Targeted');

    query.from('TestTable1');
    expect(middlewareNames(query)).to.include('Targeted');
    expect(CALLS).to.eql([]);

    await query;
    expect(CALLS).to.eql(['before:Targeted']);
  });

  it('from() keeps the attached middlewares', async () => {
    register(Targeted, { tables: ['TestTable1'] });
    const attached = new Everywhere();
    const query = (await driver()).select().attachMiddleware(attached).from('TestTable1');

    expect(query.QueryMiddlewares).to.include(attached);
    expect(query.Middlewares).to.eql([attached]);
  });

  it('a middleware registered without a condition is held by every builder', async () => {
    register(Everywhere);
    const connection = await driver();

    expect(middlewareNames(Model1.where('Id', 1))).to.include('Everywhere');
    expect(middlewareNames(connection.select().from('TestTable3'))).to.include('Everywhere');
    expect(middlewareNames(connection.del().from('TestTable3'))).to.include('Everywhere');
  });

  it('a matching middleware sorts by its order among the registered ones', () => {
    register(Last);
    register(Middle, { models: [Model1] });
    register(First);

    const names = middlewareNames(Model1.where('Id', 1)).filter((name) => ['First', 'Middle', 'Last'].includes(name));

    expect(names).to.eql(['First', 'Middle', 'Last']);
  });

  it('setTable() to another target while the before hooks run throws', async () => {
    register(MovesTable);
    const query = (await driver()).select().from('TestTable1');

    let thrown: unknown;
    try {
      await query;
    } catch (err) {
      thrown = err;
    }

    expect(thrown).to.be.instanceOf(InvalidOperation);
  });

  it('a select builder subclass without its own getter builds selects', async () => {
    register(Targeted, { methods: [QueryMethod.SELECT] });
    const connection = await driver();
    const query = connection.Container.resolve(OwnSelect, [connection]);

    expect(query.QueryTarget.method).to.eq(QueryMethod.SELECT);
    expect(middlewareNames(query)).to.include('Targeted');
  });

  it('QueryTarget of a model query names the model, its table and the method', () => {
    expect(Model1.where('Id', 1).QueryTarget).to.eql({ model: Model1, table: 'TestTable1', method: QueryMethod.SELECT });
  });

  it('setTable() to the same table while the before hooks run is allowed', async () => {
    register(KeepsTable);

    await (await driver()).select().from('TestTable1');
  });

  it('model queries carry their query method', () => {
    // Model.insert() executes; its builder comes from createQuery() like this one.
    const insert = createQuery(Model1, InsertQueryBuilder).query;
    const update = Model1.update({ Bar: 'a' }).where('Id', 1);
    const destroy = Model3.destroy();
    const softDelete = Model1.destroy();

    expect(insert.QueryTarget).to.eql({ model: Model1, table: 'TestTable1', method: QueryMethod.INSERT });
    expect(update.QueryTarget).to.eql({ model: Model1, table: 'TestTable1', method: QueryMethod.UPDATE });
    expect(destroy.QueryTarget).to.eql({ model: Model3, table: 'TestTable3', method: QueryMethod.DELETE });
    expect(softDelete.QueryTarget).to.eql({ model: Model1, table: 'TestTable1', method: QueryMethod.UPDATE });
  });

  it('Model.truncate() builds a truncate without a model', () => {
    const truncate: unknown = Model1.truncate();
    if (!(truncate instanceof TruncateTableQueryBuilder)) throw new Error('Model1.truncate() built no truncate');

    expect(truncate.QueryTarget).to.eql({ model: undefined, table: 'TestTable1', method: QueryMethod.TRUNCATE });
  });

  describe('resolves', () => {
    beforeEach(() => {
      register(CountsResolves);
      resolves = 0;
    });

    it('a model query resolves its list once', () => {
      Model1.where('Id', 1);

      expect(resolves).to.eq(1);
    });

    it('a clone takes the list of its source, and from() resolves again only for another table', async () => {
      const source = (await driver()).select().from('TestTable1');
      expect(middlewareNames(source)).to.include('CountsResolves');
      resolves = 0;

      const clone = source.clone();
      expect(middlewareNames(clone)).to.eql(middlewareNames(source));
      expect(resolves).to.eq(0);

      clone.from('TestTable1');
      expect(middlewareNames(clone)).to.include('CountsResolves');
      expect(resolves).to.eq(0);

      clone.from('TestTable3');
      expect(middlewareNames(clone)).to.include('CountsResolves');
      expect(resolves).to.eq(1);
    });

    it('a builder whose table is set before its list is read resolves once, for that table', async () => {
      const truncate = (await driver()).truncate('TestTable1');
      expect(resolves).to.eq(0);

      expect(middlewareNames(truncate)).to.include('CountsResolves');
      expect(resolves).to.eq(1);
    });

    it('a model-less select resolves for its constructor, whose afterQueryCreation runs there, and again for from()', async () => {
      const query = (await driver()).select();
      expect(resolves).to.eq(1);

      query.from('TestTable1');
      expect(middlewareNames(query)).to.include('CountsResolves');
      expect(resolves).to.eq(2);
    });
  });
});
