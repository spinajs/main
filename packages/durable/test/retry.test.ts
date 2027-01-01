import { expect } from 'chai';
import { InvalidArgument } from '@spinajs/exceptions';
import { computeBackoff, isRetryable, NonRetryableError, normalizeRetry, NormalizedRetry, type RetryDefaults, type RetryPolicyOptions } from '../src/index.js';

const fixed: NormalizedRetry = { attempts: 3, backoff: 'fixed', delayMs: 60_000, maxDelayMs: 3_600_000 };
const expo: NormalizedRetry = { attempts: 5, backoff: 'exponential', delayMs: 60_000, maxDelayMs: 1_800_000 };
const mid = () => 0.5;

describe('retry backoff', () => {
  it('computes fixed and exponential backoff with bounded jitter', () => {
    expect(computeBackoff(fixed, 3)).to.eq(60_000);
    expect(computeBackoff(expo, 1, mid)).to.eq(60_000);
    expect(computeBackoff(expo, 3, mid)).to.eq(240_000);
    expect(computeBackoff(expo, 1, () => 0)).to.eq(54_000);
    expect(computeBackoff(expo, 1, () => 1)).to.eq(66_000);
    expect(computeBackoff(expo, 10, () => 1)).to.eq(1_800_000);
  });

  it('honours NonRetryableError and retryOn', () => {
    expect(isRetryable(fixed, new Error('x'))).to.eq(true);
    expect(isRetryable(fixed, new NonRetryableError('x'))).to.eq(false);
    expect(isRetryable({ ...fixed, retryOn: (e) => (e as Error).message !== 'fatal' }, new Error('fatal'))).to.eq(false);
    const throwing = () => {
      throw new Error('bug');
    };
    expect(isRetryable({ ...fixed, retryOn: throwing }, new Error('x'))).to.eq(false);
  });

  it('keeps the inner error of a NonRetryableError', () => {
    const inner = new Error('cause');
    const err = new NonRetryableError('no', inner);
    expect(err).to.include({ name: 'NonRetryableError', message: 'no', inner });
  });
});

describe('normalizeRetry', () => {
  const defaults: RetryDefaults = { backoff: 'exponential', delayMs: 1000, maxDelayMs: 300_000 };
  const normalize = (o: RetryPolicyOptions) => normalizeRetry(o, defaults, "job 'mail'");

  it('takes what the caller left out from the defaults', () => {
    expect(normalize({ attempts: 3 })).to.deep.eq({ attempts: 3, ...defaults, retryOn: undefined });
  });

  it('keeps what the caller gave, durations as text or milliseconds', () => {
    const retryOn = () => true;
    expect(normalize({ attempts: 2, backoff: 'fixed', delay: '5s', maxDelay: 7000, retryOn })).to.deep.eq({ attempts: 2, backoff: 'fixed', delayMs: 5000, maxDelayMs: 7000, retryOn });
    expect(normalize({ attempts: 1, delay: 0 }).delayMs).to.eq(0);
  });

  it('raises the default cap to a longer delay, and keeps a cap the caller gave', () => {
    expect(normalize({ attempts: 2, delay: '1h' }).maxDelayMs).to.eq(3_600_000);
    expect(normalize({ attempts: 2, delay: '1h', maxDelay: '1m' }).maxDelayMs).to.eq(60_000);
  });

  const refused: [string, RetryPolicyOptions, string][] = [
    ['zero attempts', { attempts: 0 }, "job 'mail': retry.attempts must be an integer >= 1"],
    ['a fraction of an attempt', { attempts: 1.5 }, "job 'mail': retry.attempts must be an integer >= 1"],
    ['an unknown backoff', { attempts: 2, backoff: 'linear' as never }, "job 'mail': retry.backoff must be fixed or exponential"],
    ['a delay without a unit', { attempts: 2, delay: 'soon' }, "job 'mail' retry.delay: cannot parse duration 'soon'"],
    ['a negative cap', { attempts: 2, maxDelay: -1 }, "job 'mail' retry.maxDelay must be a non-negative number"],
  ];
  for (const [what, options, message] of refused) {
    it(`refuses ${what} and names the place`, () => {
      expect(() => normalize(options)).to.throw(InvalidArgument, message);
    });
  }
});
