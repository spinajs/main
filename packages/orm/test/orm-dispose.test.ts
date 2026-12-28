import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { expect } from 'chai';
import 'mocha';
import '@spinajs/log';
import '../src/bootstrap.js';
import type { OrmDriver } from '../src/driver.js';
import { Orm } from '../src/orm.js';
import { LazyDriver } from './lazyDriver.js';
import { registerFakes } from './misc.js';

const failing = new Set<string>();

class FailingCloseDriver extends LazyDriver {
  public async disconnect(): Promise<OrmDriver> {
    await super.disconnect();
    if (failing.has(this.Options.Name)) throw new Error(this.events.filter((e) => e === 'disconnect').length > 1 ? 'already closed' : `cannot close ${this.Options.Name}`);
    return this;
  }
}

function boot(): Promise<TestApp> {
  return createTestApp({
    config: {
      db: {
        DefaultConnection: 'first',
        Connections: [
          { Driver: 'failing-close', Name: 'first', Replicas: [{}, {}] },
          { Driver: 'failing-close', Name: 'second' },
        ],
      },
    },
    register: (c) => {
      registerFakes(c);
      c.register(FailingCloseDriver).as('failing-close');
    },
  });
}

describe('Orm.dispose() with connections that fail to close', () => {
  let app: TestApp;
  let orm: Orm;

  const eventsOf = (...drivers: Array<OrmDriver | undefined>) => drivers.map((d) => (d instanceof LazyDriver ? d.events : undefined));

  beforeEach(async () => {
    app = await boot();
    orm = await app.resolve<Orm>(Orm);
  });

  afterEach(async () => {
    failing.clear();
    await app.dispose();
  });

  it('closes the other connections and replicas, and rejects naming each failure once', async () => {
    failing.add('first').add('first:replica:0').add('late');
    orm.addConnection('late', { Driver: 'failing-close', Name: 'late' });
    const late = orm.Connections.get('late');

    const error: unknown = await orm.dispose().then(
      () => undefined,
      (err: unknown) => err,
    );

    // `first` is also stored under `default`
    expect(eventsOf(orm.Connections.get('first'))).to.deep.equal([['connect', 'disconnect', 'disconnect']]);
    expect(eventsOf(orm.Connections.get('second'), ...(orm.Replicas.get('first') ?? []))).to.deep.equal(Array(3).fill(['connect', 'disconnect']));
    expect(eventsOf(late)).to.deep.equal([['disconnect']]);
    if (!(error instanceof AggregateError)) throw new Error(`expected an AggregateError, got ${String(error)}`);
    expect(error.errors.map((e: Error) => e.message)).to.deep.equal(['cannot close late', 'cannot close first', 'cannot close first:replica:0']);
    expect(error.message).to.equal('ORM connections failed to close: late: cannot close late; first: cannot close first; first:replica:0: cannot close first:replica:0');
  });
});
