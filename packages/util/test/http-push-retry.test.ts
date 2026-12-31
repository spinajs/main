import { expect } from 'chai';
import * as sinon from 'sinon';

import { httpPushRetry } from '../src/index.js';

describe('httpPushRetry', () => {
  let clock: sinon.SinonFakeTimers;
  const failed = (status?: number, headers: Record<string, unknown> = {}) => Object.assign(new Error('failed'), status !== undefined && { response: { status, headers } });

  beforeEach(() => {
    clock = sinon.useFakeTimers();
  });
  afterEach(() => clock.restore());

  /** The delays between the calls, in ms, and whether the last call failed. */
  async function run(push: sinon.SinonStub): Promise<{ delays: number[]; failed: boolean }> {
    const calls: number[] = [];
    const result = httpPushRetry()
      .execute(() => {
        calls.push(Date.now());
        return push();
      })
      .then(
        () => false,
        () => true,
      );
    await clock.runAllAsync();
    return { delays: calls.slice(1).map((at, i) => at - calls[i]), failed: await result };
  }

  it('gives up after five retries that wait at most 5 s each', async () => {
    for (const error of [failed(), failed(429), failed(502), failed(503), failed(504)]) {
      const { delays, failed: gaveUp } = await run(sinon.stub().rejects(error));
      expect(gaveUp).to.eq(true);
      expect(delays).to.have.length(5);
      expect(Math.max(...delays)).to.be.at.most(5000);
    }
  });

  it('does not retry a permanent error', async () => {
    for (const status of [400, 401, 403, 404, 413, 500]) {
      expect(await run(sinon.stub().rejects(failed(status))), `status ${status}`).to.deep.eq({ delays: [], failed: true });
    }
  });

  it('waits as long as Retry-After asks, at most 5 s', async () => {
    const push = sinon.stub();
    push.onCall(0).rejects(failed(503, { 'retry-after': '3' }));
    push.onCall(1).rejects(failed(429, { 'retry-after': 3600 }));
    push.onCall(2).resolves();
    expect(await run(push)).to.deep.eq({ delays: [3000, 5000], failed: false });
  });
});
