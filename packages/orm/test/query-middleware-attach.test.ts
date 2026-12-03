import { InvalidOperation } from '@spinajs/exceptions';
import { useTestApp } from '@spinajs/testing';
import * as chai from 'chai';
import 'mocha';
import * as sinon from 'sinon';
import { FakeSqliteDriver, ormApp, registerRelationHydrators } from './misc.js';
import { QueryMiddleware } from '../src/interfaces.js';
import type { QueryBuilder } from '../src/builders.js';
import { Orm } from '../src/orm.js';
import { Model1 } from './mocks/models/Model1.js';
import '../src/bootstrap.js';
import '@spinajs/log';

const expect = chai.expect;

const CALLS: string[] = [];

abstract class Recording extends QueryMiddleware {
  public afterQueryCreation(): void {
    CALLS.push(`created:${this.constructor.name}`);
  }

  public beforeQueryExecution(): void {
    CALLS.push(`before:${this.constructor.name}`);
  }

  public afterQueryExecution(): void {
    CALLS.push(`after:${this.constructor.name}`);
  }
}

class Registered extends Recording {
  public order = 100;
}

class Attached extends Recording {
  public order = 50;
}

class AttachedLate extends Recording {
  public order = 100;
}

class Quiet extends QueryMiddleware {
  public afterQueryCreation(): void {}
  public beforeQueryExecution(_query: QueryBuilder): void {}
}

class AttachesLate extends Quiet {
  constructor(private readonly late: QueryMiddleware) {
    super();
  }

  public beforeQueryExecution(query: QueryBuilder): void {
    query.attachMiddleware(this.late);
  }
}

class RemovesVictim extends Quiet {
  public order = 10;

  constructor(private readonly victim: QueryMiddleware) {
    super();
  }

  public beforeQueryExecution(query: QueryBuilder): void {
    query.removeMiddleware(this.victim);
  }
}

async function rejectionOf(promise: PromiseLike<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected a rejection');
}

class AttachedTransactional extends Recording {
  public transactional(): boolean {
    CALLS.push(`asked:${this.constructor.name}`);
    return true;
  }
}

describe('A query middleware attached to one builder', () => {
  useTestApp(() =>
    ormApp({
      register: (c) => {
        registerRelationHydrators(c);
        c.register(Registered).as(QueryMiddleware);
      },
      resolve: [Orm],
    }),
  );

  beforeEach(() => {
    CALLS.length = 0;
    sinon.stub(FakeSqliteDriver.prototype, '_execute_for_test').returns(Promise.resolve([]));
  });

  afterEach(() => {
    sinon.restore();
  });

  const own = (phase: string) => CALLS.filter((c) => c.startsWith(`${phase}:`)).map((c) => c.slice(phase.length + 1));

  it('runs with the registered ones, in order, before and after the statement', async () => {
    await Model1.select().attachMiddleware(new Attached()).attachMiddleware(new AttachedLate());

    expect(own('before')).to.eql(['Attached', 'Registered', 'AttachedLate']);
    expect(own('after')).to.eql(['Attached', 'Registered', 'AttachedLate']);
  });

  it('does not reach another builder', async () => {
    Model1.select().attachMiddleware(new Attached());
    CALLS.length = 0;

    await Model1.select();

    expect(own('before')).to.eql(['Registered']);
  });

  it('its afterQueryCreation is not called', () => {
    Model1.select().attachMiddleware(new Attached());

    expect(own('created')).to.eql(['Registered']);
  });

  it('the same instance is added once', async () => {
    const attached = new Attached();

    await Model1.select().attachMiddleware(attached).attachMiddleware(attached);

    expect(own('before')).to.eql(['Attached', 'Registered']);
  });

  it('a clone keeps it', async () => {
    const source = Model1.select().attachMiddleware(new Attached());

    await source.clone();

    expect(own('before')).to.eql(['Attached', 'Registered']);
  });

  it('QueryMiddlewares lists the registered and the attached ones in order', () => {
    const attached = new Attached();
    const query = Model1.select().attachMiddleware(attached);

    expect(query.QueryMiddlewares).to.include(attached);
    expect(query.QueryMiddlewares.filter((m) => m instanceof Recording).map((m) => m.constructor.name)).to.eql(['Attached', 'Registered']);
  });

  it('removeMiddleware() takes an attached one off, by instance or by class', async () => {
    const attached = new Attached();

    await Model1.select().attachMiddleware(attached).attachMiddleware(new AttachedLate()).removeMiddleware(attached).removeMiddleware(AttachedLate);

    expect(own('before')).to.eql(['Registered']);
  });

  it('removeMiddleware() of one that is not on the builder changes nothing', async () => {
    await Model1.select().attachMiddleware(new Attached()).removeMiddleware(new Attached()).removeMiddleware(AttachedLate);

    expect(own('before')).to.eql(['Attached', 'Registered']);
  });

  it('removeMiddleware() refuses a middleware registered for every builder, and removes nothing then', () => {
    const query = Model1.select().attachMiddleware(new Attached());

    expect(() => query.removeMiddleware(Registered)).to.throw(InvalidOperation, /registered for every query builder/);
    // Recording matches the registered one and the attached one.
    expect(() => query.removeMiddleware(Recording)).to.throw(InvalidOperation);
    expect(query.checkMiddleware(Attached)).to.equal(true);
  });

  it('a clone can remove what its source attached, and the source keeps it', async () => {
    const source = Model1.select().attachMiddleware(new Attached());

    await source.clone().removeMiddleware(Attached);
    expect(own('before')).to.eql(['Registered']);

    CALLS.length = 0;
    await source;
    expect(own('before')).to.eql(['Attached', 'Registered']);
  });

  it('checkMiddleware() answers for registered and attached ones, by instance or by class', () => {
    const attached = new Attached();
    const query = Model1.select().attachMiddleware(attached);

    expect(query.checkMiddleware(attached)).to.equal(true);
    expect(query.checkMiddleware(Attached)).to.equal(true);
    expect(query.checkMiddleware(Registered)).to.equal(true);
    expect(query.checkMiddleware(new Attached())).to.equal(false);
    expect(query.checkMiddleware(AttachedLate)).to.equal(false);
    expect(Model1.select().checkMiddleware(Attached)).to.equal(false);
  });

  it('refuses attachMiddleware() and removeMiddleware() from a hook of the same query', async () => {
    const attach = await rejectionOf(Model1.select().attachMiddleware(new AttachesLate(new Quiet())));
    const victim = new Quiet();
    const remove = await rejectionOf(Model1.select().attachMiddleware(new RemovesVictim(victim)).attachMiddleware(victim));

    expect(attach).to.be.instanceOf(InvalidOperation);
    expect(remove).to.be.instanceOf(InvalidOperation);
  });

  it('lets the list change again after the hooks ran', async () => {
    const query = Model1.select().attachMiddleware(new Quiet());
    await query;

    expect(() => query.attachMiddleware(new Quiet())).not.to.throw();
  });

  it('its transactional() is asked like that of a registered one', async () => {
    await Model1.select().attachMiddleware(new AttachedTransactional());

    expect(own('asked')).to.eql(['AttachedTransactional']);
    expect(own('before')).to.eql(['AttachedTransactional', 'Registered']);
  });
});
