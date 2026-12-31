import { expect } from 'chai';
import 'mocha';
import sinon from 'sinon';
import { GuardedStore } from '../src/guarded-store.js';
import { MemoryCacheStore, RefusedBumps } from '../src/index.js';
import type { CacheStore, TagBump } from '../src/index.js';

const LABELS = { cache: 'c' };
const bumps = (...tags: string[]): TagBump[] => tags.map((tag) => ({ tag, version: `stamp.${tag}` }));

describe('GuardedStore', () => {
  let store: MemoryCacheStore;
  let guarded: GuardedStore;
  let calls: number;

  beforeEach(() => {
    sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
    store = new MemoryCacheStore();
    guarded = new GuardedStore(store, { name: 'c', breakerFailures: 2, breakerResetMs: 1000 }, new RefusedBumps(60_000), 'cache c');
    calls = 0;
  });

  afterEach(() => sinon.restore());

  const ask = (answer: () => Promise<number>): Promise<number | undefined> =>
    guarded.call('get', LABELS, (_store: CacheStore) => {
      calls += 1;
      return answer();
    });
  const down = (): Promise<number> => Promise.reject(new Error('down'));
  const up = (): Promise<number> => Promise.resolve(7);
  const pass = (ms: number): number => sinon.clock.tick(ms);

  it('answers undefined for a failure, skips the store after enough failures in a row, and lets one call through per period', async () => {
    expect([await ask(down), await ask(up), await ask(down), await ask(down), await ask(up), calls]).to.deep.eq([undefined, 7, undefined, undefined, undefined, 4]);
    pass(1000);
    expect([await ask(down), await ask(up), calls]).to.deep.eq([undefined, undefined, 5]);
    pass(1000);
    expect([await ask(up), await ask(up), calls]).to.deep.eq([7, 7, 7]);
  });

  it('sends a refused bump before the next call, and counts a second refusal as a failure of the store', async () => {
    const bump = sinon.stub(store, 'bump').rejects(new Error('down'));
    await guarded.bump(bumps('any:t'), LABELS);
    for (let i = 0; i < 3; i += 1) expect(await ask(up)).to.eq(undefined);
    // Once when it was given, twice before a call; then the breaker is open.
    expect([calls, bump.callCount]).to.deep.eq([0, 3]);
    bump.resolves();
    pass(1000);
    expect([await ask(up), calls, bump.callCount]).to.deep.eq([7, 1, 4]);
  });
});
