import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { RefusedCopies, type CopyDecision } from '../src/index.js';

const retry: CopyDecision = { action: 'retry', attempt: 1, delayMs: 100, headers: { 'x-retry-count': '1' } };
const deadLetter: CopyDecision = { action: 'dead-letter', channel: '/queue/dlq', reason: 'exhausted', headers: { 'x-error': 'boom' } };

describe('RefusedCopies', () => {
  let clock: sinon.SinonFakeTimers;
  let refused: RefusedCopies;

  beforeEach(() => {
    clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    refused = new RefusedCopies();
  });

  afterEach(() => clock.restore());

  it('doubles the hold from 1 s up to 60 s for each refusal of one delivery in a row', () => {
    const holds = Array.from({ length: 8 }, () => refused.refuse('q\u0000a', retry));
    expect(holds).to.deep.equal([1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);
    expect(refused.refuse('q\u0000b', retry), 'another delivery starts at 1 s').to.equal(1000);
  });

  it('returns the decision of the last refusal until it is forgotten, and starts again at 1 s after that', () => {
    expect(refused.decisionFor('a')).to.equal(undefined);
    refused.refuse('a', retry);
    expect(refused.decisionFor('a')).to.equal(retry);
    refused.refuse('a', deadLetter);
    expect(refused.decisionFor('a')).to.equal(deadLetter);

    refused.forget('a');
    expect(refused.decisionFor('a')).to.equal(undefined);
    expect(refused.refuse('a', retry)).to.equal(1000);
  });

  it('holds a delivery without a key 1 s every time and does not remember it', () => {
    expect([refused.refuse(undefined, retry), refused.refuse(undefined, retry)]).to.deep.equal([1000, 1000]);
    expect(refused.decisionFor(undefined)).to.equal(undefined);
    expect(clock.countTimers()).to.equal(0);
  });

  it('drops an entry 60 s after its hold, counted from the last refusal', () => {
    refused.refuse('a', retry);
    clock.tick(60_000);
    refused.refuse('a', retry);
    clock.tick(2000 + 60_000 - 1);
    expect(refused.decisionFor('a'), 'the redelivery may still come').to.equal(retry);
    clock.tick(1);
    expect(refused.decisionFor('a')).to.equal(undefined);
  });

  it('runs a held call after its delay, and none after clear()', () => {
    const first = sinon.spy();
    const second = sinon.spy();
    refused.later(1000, first);
    refused.later(2000, second);
    clock.tick(1000);
    refused.refuse('a', retry);
    refused.clear();
    clock.tick(120_000);
    expect(first.callCount).to.equal(1);
    expect(second.callCount).to.equal(0);
    expect(refused.decisionFor('a')).to.equal(undefined);
    expect(clock.countTimers()).to.equal(0);
  });
});
