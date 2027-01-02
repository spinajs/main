import 'mocha';
import { expect } from 'chai';
import { AutoinjectNamedService } from '@spinajs/configuration';
import { NewInstance, type ResolvesAsync } from '@spinajs/di';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';
import { MemoryThrottleStore, THROTTLE_CONFIGURATION_SCHEMA, THROTTLE_STORE, ThrottleStore } from '../src/index.js';

class RedisThrottleStore extends MemoryThrottleStore {}
class MongoThrottleStore extends MemoryThrottleStore {}

@NewInstance()
class Limiter {
  declare readonly [ResolvesAsync]: true;

  @AutoinjectNamedService('throttle.service', ThrottleStore, THROTTLE_STORE)
  readonly Store: ThrottleStore;
}

async function chosen(throttle: Record<string, unknown>, ...stores: (typeof MemoryThrottleStore)[]): Promise<string> {
  const app = await createTestApp({
    scope: 'child',
    bootstrap: false,
    config: { throttle },
    register: (c) => {
      for (const store of stores) c.register(store).as(ThrottleStore);
    },
  });
  return (await app.container.resolve(Limiter)).Store.constructor.name;
}

const failure = (work: Promise<unknown>): Promise<string> => work.then(() => 'no error', String);

describe('throttle.service', () => {
  afterEach(disposeTestApps);

  // Asked directly: the files that import the database entry register its store for the whole process.
  it('unset: the memory store while it is the only one, else the only other one', () => {
    expect(THROTTLE_STORE.default(['MemoryThrottleStore'])).to.equal('MemoryThrottleStore');
    expect(THROTTLE_STORE.default(['MemoryThrottleStore', 'RedisThrottleStore'])).to.equal('RedisThrottleStore');
  });

  it('unset with two other stores stops the start and names them', async () => {
    expect(await failure(chosen({}, RedisThrottleStore, MongoThrottleStore))).to.contain('throttle.service').and.contain('"RedisThrottleStore"').and.contain('"MongoThrottleStore"');
  });

  it('unset with a store registered by a factory without a name stops the start', async () => {
    const app = await createTestApp({ scope: 'child', bootstrap: false, register: (c) => void c.register(() => new RedisThrottleStore()).as(ThrottleStore) });
    expect(await failure(app.container.resolve(Limiter) as Promise<unknown>)).to.contain('throttle.service').and.contain('without a name');
  });

  it('set: that store; a name nobody registered stops the start', async () => {
    expect(await chosen({ service: 'MemoryThrottleStore' }, RedisThrottleStore)).to.equal('MemoryThrottleStore');
    expect(await failure(chosen({ service: 'RedisStore' }))).to.contain('throttle.service "RedisStore"').and.contain('"MemoryThrottleStore"');
  });
});

describe('throttle schema', () => {
  afterEach(disposeTestApps);

  it('fills the limits and names no store', async () => {
    const app = await createTestApp({ scope: 'child', bootstrap: false });
    expect(app.config.get('throttle')).to.deep.equal({ maxRows: 1_000_000, resetAfterSeconds: 86_400 });
  });

  it('refuses a key it does not know and limits out of range', async () => {
    const bad = (throttle: unknown) => configurationViolations({ schemas: [THROTTLE_CONFIGURATION_SCHEMA], config: { throttle } });
    expect(await bad({ maxRow: 10 })).to.deep.equal(['throttle.maxRow']);
    expect(await bad({ secret: 's'.repeat(31) })).to.deep.equal(['throttle.secret']);
    expect(await bad({ secret: `vault://prod/${'s'.repeat(40)}` }), 'a reference nothing resolved').to.deep.equal(['throttle.secret']);
    expect(await bad({ secret: null })).to.deep.equal([]);
    expect(await bad({ maxRows: 3 })).to.deep.equal(['throttle.maxRows']);
    expect(await bad({ resetAfterSeconds: 0 })).to.deep.equal(['throttle.resetAfterSeconds']);
  });
});
