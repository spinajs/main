import { expect } from 'chai';
import { MemoryEmailVerificationStore } from '../src/stores/memory.js';
import { storeContract } from '../src/testing/index.js';

storeContract('MemoryEmailVerificationStore', async () => new MemoryEmailVerificationStore());

describe('MemoryEmailVerificationStore verdict limit', () => {
  it('holds 100000 verdicts and drops the least recently used one beyond that', async () => {
    const store = new MemoryEmailVerificationStore();
    const add = (domain: string) => store.setVerdict('dns', domain, { result: 'unknown', reason: 'resolves', checkedAt: 1 }, 3600);
    for (let i = 0; i < 100_000; i++) await add(`d${i}.example`);
    expect(await store.getVerdict('dns', 'd0.example')).to.not.eq(null);
    await add('one-more.example');
    expect(await store.getVerdict('dns', 'd1.example')).to.eq(null);
    expect(await store.getVerdict('dns', 'd0.example')).to.not.eq(null);
    expect(await store.getVerdict('dns', 'one-more.example')).to.not.eq(null);
  });
});
