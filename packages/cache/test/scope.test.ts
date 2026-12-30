import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';
import { CacheKeys, CacheScope, CacheService, MemoryCacheStore, cache } from '../src/index.js';

const answers = new Map<string, readonly string[] | null>();

abstract class Answering extends CacheScope {
  public segments(): readonly string[] | null {
    return answers.get(this.constructor.name) ?? [];
  }
}
class ScopeA extends Answering {}
class ScopeB extends Answering {}
class ScopeC extends Answering {}
class Scopea extends Answering {}

function containerOf(...scopes: (typeof ScopeA)[]): IContainer {
  const container = new Container();
  for (const scope of scopes) container.register(scope).as(CacheScope);
  return container;
}

// Park-Miller: the same cases on every run, so a failure can be reproduced.
function random(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}

const ATOMS = ['', '/', '//', '%', '%25', '0', '1', '2', '5', '10', 'undefined', 'null', 'a', 'B=5', ' ', 'é', '日本', '😀', 'tenant:5'];

describe('CacheScope keys', () => {
  afterEach(() => answers.clear());

  it('never gives two different scope answers one store key, and one answer always the same key', async () => {
    const scopes = [ScopeA, ScopeB, ScopeC];
    // Every subset of the three scopes, so that processes registering different scopes are compared too.
    const cases = [0, 1, 2, 3, 4, 5, 6, 7].map((mask) => {
      const subset = scopes.filter((_, i) => Math.floor(mask / 2 ** i) % 2 === 1);
      return { subset, keys: containerOf(...subset).resolve(CacheKeys) };
    });
    const next = random(20_261_126);
    const text = (): string => Array.from({ length: next(4) }, () => ATOMS.at(next(ATOMS.length)) ?? '').join('');
    const seen = new Map<string, string>();
    for (let round = 0; round < 500; round += 1) {
      for (const { subset, keys } of cases) {
        const input = subset.map((scope) => [scope.name, Array.from({ length: next(4) }, text)] as const);
        for (const [name, parts] of input) answers.set(name, parts);
        const own = text();
        const key = String(await keys.storeKey('default', own));
        expect(await keys.storeKey('default', own)).to.eq(key);
        const identity = JSON.stringify([input, own]);
        expect(seen.get(key) ?? identity, key).to.eq(identity);
        seen.set(key, identity);
        answers.clear();
      }
    }
  });

  it('keeps the entry of scope answers A=[] B=[5] from a read under A=[5] B=[]', async () => {
    const app = await createTestApp({ config: { cache: { caches: { default: {} } } }, register: (container) => [ScopeA, ScopeB].map((scope) => container.register(scope).as(CacheScope)) });
    try {
      answers.set('ScopeA', []).set('ScopeB', ['5']);
      await cache().set('k', 'B=5', { ttl: '1m' });
      answers.set('ScopeA', ['5']).set('ScopeB', []);
      expect(await cache().get('k')).to.eq(undefined);
    } finally {
      await app.dispose();
    }
  });

  it('keeps the scope of the root container in the key when a child container adds its own', async () => {
    const app = await createTestApp({ config: { cache: { caches: { default: {} } } }, register: (container) => container.register(ScopeA).as(CacheScope) });
    try {
      const child = app.container.child({ isolateSingletons: true });
      child.register(ScopeB).as(CacheScope);
      answers.set('ScopeA', ['tenant:t1']).set('ScopeB', ['region:eu']);
      expect(await child.resolve(CacheKeys).storeKey('default', 'k')).to.eq('default/ScopeA/1/tenant%3At1/ScopeB/1/region%3Aeu//k');

      await cache('default', child).set('k', 'of t1', { ttl: '1m' });
      expect(await cache('default', child).get('k')).to.eq('of t1');
      answers.set('ScopeA', ['tenant:t2']);
      expect(await cache('default', child).get('k')).to.eq(undefined);
      await child.dispose();
    } finally {
      await app.dispose();
    }
  });

  // Fails when a child container shares the CacheKeys of its parent: tenants of two children would share entries of one store.
  it('puts the scope of a child container into the keys of its own CacheService, also after its parent used a cache', async () => {
    const app = await createTestApp({ config: { cache: { caches: { default: {} } } } });
    const stored = sinon.spy(MemoryCacheStore.prototype, 'set');
    try {
      await cache('default', app.container).set('k', 'root', { ttl: '1m' });
      const child = app.container.child();
      child.register(CacheService).asSelf();
      child.register(ScopeB).as(CacheScope);
      answers.set('ScopeB', ['b']);
      await cache('default', child).set('k', 'child', { ttl: '1m' });
      expect(stored.args.map(([key]) => key)).to.deep.eq(['default//k', 'default/ScopeB/1/b//k']);
      await child.dispose();
    } finally {
      stored.restore();
      await app.dispose();
    }
  });

  it('asks a scope whose factory is asynchronous from the first call on', async () => {
    const container = new Container();
    container.register(() => Promise.resolve(new ScopeA())).as(CacheScope);
    answers.set('ScopeA', ['a']);
    expect(await container.resolve(CacheKeys).storeKey('default', 'k')).to.eq('default/ScopeA/1/a//k');
  });

  // Fails when the scopes are read once: two tenants would share the entries of a cache used before the scope arrived.
  it('asks a scope registered after the first key', async () => {
    const container = new Container();
    const keys = container.resolve(CacheKeys);
    expect(await keys.storeKey('default', 'k')).to.eq('default//k');
    container.register(ScopeA).as(CacheScope);
    answers.set('ScopeA', ['a']);
    expect(await keys.storeKey('default', 'k')).to.eq('default/ScopeA/1/a//k');
  });

  // Fails with localeCompare, which puts 'Scopea' before 'ScopeB'.
  it('orders scopes by the code units of their class names', async () => {
    answers.set('ScopeB', ['b']).set('Scopea', ['a']);
    expect(await containerOf(Scopea, ScopeB).resolve(CacheKeys).storeKey('default', 'k')).to.eq('default/ScopeB/1/b/Scopea/1/a//k');
  });
});
