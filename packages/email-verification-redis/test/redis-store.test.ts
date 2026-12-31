import { expect } from 'chai';
import { storeContract } from '@spinajs/email-verification/testing';
import type { TestApp } from '@spinajs/testing';
import { RedisEmailVerificationStore } from '../src/index.js';
import { mockApp, raw } from './support.js';

let contractApp: TestApp | undefined;

storeContract(
  'RedisEmailVerificationStore',
  async () => {
    contractApp ??= await mockApp();
    await raw.flushall();
    return contractApp.resolve(RedisEmailVerificationStore);
  },
  {
    dispose: async () => {
      await contractApp?.dispose();
      contractApp = undefined;
    },
  },
);

describe('RedisEmailVerificationStore keys', () => {
  let app: TestApp;
  let store: RedisEmailVerificationStore;

  beforeEach(async () => {
    await raw.flushall();
    app = await mockApp();
    store = await app.resolve(RedisEmailVerificationStore);
  });

  afterEach(() => app.dispose());

  it('writes verdicts under the ev: prefix with a TTL', async () => {
    await store.setVerdict('dns', 'a.com', { result: 'refuse', reason: 'null_mx', checkedAt: 1 }, 60);
    expect(await raw.pttl('ev:verdict:dns:a.com')).to.be.greaterThan(0);
  });

  it('keeps no temporary key after a replace', async () => {
    await store.replaceSource('src', 'block', ['a.com', 'b.com']);
    expect((await raw.keys('ev:*')).sort()).to.deep.eq(['ev:internal:listVersion', 'ev:list:block:src', 'ev:lists']);
    expect(await raw.smembers('ev:lists')).to.deep.eq(['block:src']);
  });

  it('leaves the live list without a TTL after a replace', async () => {
    await store.replaceSource('src', 'block', ['a.com']);
    expect(await raw.pttl('ev:list:block:src')).to.eq(-1);
  });

  it('returns null for a corrupt cached verdict', async () => {
    await raw.set('ev:verdict:dns:a.com', '{not json');
    expect(await store.getVerdict('dns', 'a.com')).to.eq(null);
    await raw.set('ev:verdict:dns:b.com', JSON.stringify({ result: 'maybe', checkedAt: 1 }));
    expect(await store.getVerdict('dns', 'b.com')).to.eq(null);
  });

  it('does not let setMeta collide with the list version', async () => {
    await store.upsertEntries([{ domain: 'a.com', kind: 'block', source: 'src' }]);
    await store.setMeta('listVersion', 'x');
    expect(await store.listVersion()).to.eq('1');
  });

  it('surfaces a command error from a transaction', async () => {
    await raw.set('ev:list:block:src', 'not-a-set');
    let err: unknown;
    await store.upsertEntries([{ domain: 'a.com', kind: 'block', source: 'src' }]).catch((e: unknown) => void (err = e));
    expect(err).to.be.instanceOf(Error);
  });

  it('handles large batches', async () => {
    const domains = Array.from({ length: 2500 }, (_, i) => `d${i}.com`);
    await store.upsertEntries(domains.map((domain) => ({ domain, kind: 'block' as const, source: 'src' })));
    await store.removeEntries('block', domains, 'src');
    expect(await raw.scard('ev:list:block:src')).to.eq(0);
  });
});
