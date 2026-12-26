import 'mocha';
import { expect } from 'chai';
import { delay, rateLimit } from '../src/index.js';

const rejection = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => (e as Error).message,
  );

describe('delay', () => {
  it('waits, then resolves with the result of a plain or an async callback', async () => {
    const started = Date.now();
    // The declared types are part of the test: an async callback gives Promise<number>, not Promise<Promise<number>>.
    const plain: Promise<number> = delay(20, () => 1);
    const later: Promise<number> = delay(20, async () => 2);

    expect(await Promise.all([plain, later])).to.deep.equal([1, 2]);
    expect(Date.now() - started).to.be.at.least(15);
  });

  it('rejects when the callback throws or its promise rejects', async () => {
    const thrown = delay(0, () => {
      throw new Error('thrown');
    });
    const rejected = delay(0, () => Promise.reject(new Error('rejected')));

    expect(await Promise.all([rejection(thrown), rejection(rejected)])).to.deep.equal(['thrown', 'rejected']);
  });
});

describe('rateLimit', () => {
  it('has the type of the awaited result', async () => {
    const limited: Promise<string> = rateLimit('delay.test', async () => 'sent', 1);
    expect(await limited).to.equal('sent');
  });
});
