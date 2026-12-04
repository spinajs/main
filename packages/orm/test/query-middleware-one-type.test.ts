import { InvalidOperation } from '@spinajs/exceptions';
import { useTestApp } from '@spinajs/testing';
import * as chai from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import { FakeSqliteDriver, ormApp, registerRelationHydrators } from './misc.js';
import { QueryMiddleware } from '../src/interfaces.js';
import type { IQueryMiddleware } from '../src/interfaces.js';
import type { QueryBuilder } from '../src/builders.js';
import type { ModelBase } from '../src/model.js';
import { Orm } from '../src/orm.js';
import { Model1 } from './mocks/models/Model1.js';
import '../src/bootstrap.js';
import '@spinajs/log';

const expect = chai.expect;

const CALLS: string[] = [];

class RegisteredRows extends QueryMiddleware {
  public order = 10;

  public afterQuery(rows: unknown[]): unknown[] {
    CALLS.push('afterQuery:RegisteredRows');
    return rows;
  }

  public modelCreation(_row: unknown): ModelBase | null {
    CALLS.push('modelCreation:RegisteredRows');
    return null;
  }

  public async afterHydration(_models: ModelBase[]): Promise<void> {
    CALLS.push('afterHydration:RegisteredRows');
  }
}

class NoHooks extends QueryMiddleware {}

class AttachesInBeforeHook extends QueryMiddleware {
  public beforeQueryExecution(query: QueryBuilder): void {
    query.middleware({
      afterQuery: (rows: unknown) => {
        CALLS.push('afterQuery:AttachedInBeforeHook');
        return rows;
      },
    });
  }
}

function recording(name: string): IQueryMiddleware<unknown[]> {
  return {
    afterQuery: (rows) => {
      CALLS.push(`afterQuery:${name}`);
      return rows;
    },
    modelCreation: () => {
      CALLS.push(`modelCreation:${name}`);
      return null;
    },
    afterHydration: async () => {
      CALLS.push(`afterHydration:${name}`);
    },
  };
}

const own = (phase: string) => CALLS.filter((c) => c.startsWith(`${phase}:`)).map((c) => c.slice(phase.length + 1));

describe('One query middleware type', () => {
  useTestApp(() =>
    ormApp({
      register: (c) => {
        registerRelationHydrators(c);
        c.register(RegisteredRows).as(QueryMiddleware);
        c.register(NoHooks).as(QueryMiddleware);
      },
      resolve: [Orm],
    }),
  );

  beforeEach(() => {
    CALLS.length = 0;
    sinon.stub(FakeSqliteDriver.prototype, '_execute_for_test').returns(Promise.resolve([{ Id: 1 }]));
  });

  afterEach(() => {
    sinon.restore();
  });

  it('a registered middleware with result hooks runs them, before the attached ones of a higher order', async () => {
    await Model1.select().attachMiddleware({ order: 20, ...recording('Attached') });

    expect(own('afterQuery')).to.eql(['RegisteredRows', 'Attached']);
    expect(own('afterHydration')).to.have.members(['RegisteredRows', 'Attached']);
  });

  it('middleware() attaches: a plain object needs only the hooks it uses', async () => {
    const hydrated: number[] = [];
    await Model1.select().middleware({ afterHydration: async (models) => void hydrated.push(models.length) });

    expect(hydrated).to.eql([1]);
  });

  it('modelCreation is asked of the last attached first', async () => {
    await Model1.select().middleware(recording('First')).middleware(recording('Second'));

    expect(own('modelCreation')).to.eql(['RegisteredRows', 'Second', 'First']);
  });

  it('result hooks follow order across registered and attached middlewares', async () => {
    await Model1.select()
      .attachMiddleware({ order: 5, ...recording('Early') })
      .attachMiddleware({ order: 20, ...recording('Late') });

    expect(own('afterQuery')).to.eql(['Early', 'RegisteredRows', 'Late']);
    expect(own('modelCreation')).to.eql(['Late', 'RegisteredRows', 'Early']);
  });

  it('mergeRelations() hands over attached result-only middlewares, not attached execution middlewares', () => {
    const rows = recording('Merged');
    const execution: IQueryMiddleware = { beforeQueryExecution: () => undefined };
    const merged = Model1.select().attachMiddleware(rows).attachMiddleware(execution);
    const query = Model1.select();

    query.mergeRelations(merged);

    expect(query.Middlewares).to.include(rows).and.not.to.include(execution);
  });

  it('Middlewares lists the attached middlewares only, in attach order', () => {
    const first = recording('First');
    const second = recording('Second');
    const query = Model1.select();
    // a model query starts with the discrimination middleware createQuery attached
    const created = [...query.Middlewares];
    query.middleware(first).attachMiddleware(second);

    expect(query.Middlewares).to.eql([...created, first, second]);
    expect(query.Middlewares.some((m) => m instanceof RegisteredRows)).to.eq(false);
    expect(query.QueryMiddlewares).to.include(first).and.to.include(second);
  });

  it('a middleware without any hook does not break a query', async () => {
    const result = await Model1.select();

    expect(result).to.have.length(1);
  });

  it('a result-only middleware can be attached while the before hooks run', async () => {
    const rows = sinon.spy((data: unknown) => data);
    const attaches: IQueryMiddleware = { beforeQueryExecution: (query) => void query.middleware({ afterQuery: rows }) };
    await Model1.select().attachMiddleware(attaches);

    expect(rows.calledOnce).to.eq(true);
  });

  it('a QueryMiddleware instance can be attached to a typed builder', async () => {
    await Model1.select().attachMiddleware(new AttachesInBeforeHook());

    expect(own('afterQuery')).to.include('AttachedInBeforeHook');
  });

  it('a middleware with an execution hook is still refused while the before hooks run', async () => {
    const late: IQueryMiddleware = { beforeQueryExecution: () => undefined };
    const refusing: IQueryMiddleware = { beforeQueryExecution: (query) => void query.attachMiddleware(late) };
    let error: unknown;
    try {
      await Model1.select().attachMiddleware(refusing);
    } catch (err) {
      error = err;
    }

    expect(error).to.be.instanceOf(InvalidOperation);
  });

  it('asRaw() skips every result hook', async () => {
    await Model1.select().middleware(recording('Attached')).asRaw();

    expect(own('afterQuery')).to.eql([]);
  });
});
