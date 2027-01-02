import assert from 'node:assert/strict';
import 'mocha';
import { MemoryAuthnThrottle } from '@spinajs/authn';
import { AuthnThrottle, DEFAULT_THROTTLE_PARAMS } from '@spinajs/authn/contracts';
import type { ThrottleKey } from '@spinajs/authn/contracts';
import { FakeClock } from '../../src/fakes/index.js';
import { backoffSchedule, retryAfterSeconds, walkBackoff } from '../../src/helpers/index.js';
import { backoffDelayMs } from '@spinajs/util';

const IP = '192.0.2.10';
const acct = DEFAULT_THROTTLE_PARAMS.login.account!;
const ipP = DEFAULT_THROTTLE_PARAMS.login.ip!;
const pwKeys = (l: string, ip: string): ThrottleKey[] => [
  { kind: 'account', value: l },
  { kind: 'account-ip', value: `${l}|${ip}` },
  { kind: 'ip', value: ip },
];

class Open extends AuthnThrottle {
  async attempt(): Promise<{ allowed: true }> {
    return { allowed: true };
  }
  async succeed(): Promise<void> {}
}

describe('backoff helpers', () => {
  it('backoffSchedule gives the default login account schedule', () => {
    assert.deepEqual(backoffSchedule(acct, 13), [0, 0, 0, 0, 0, 1000, 3000, 7000, 15000, 31000, 63000, 123000, 183000]);
  });

  it('backoffDelayMs is zero before free and capped', () => {
    assert.equal(backoffDelayMs(acct, 4), 0);
    assert.equal(backoffDelayMs(acct, 5), 1000);
    assert.equal(backoffDelayMs(acct, 6), 2000);
    assert.equal(backoffDelayMs(acct, 40), 60000);
  });

  it('retryAfterSeconds rounds up', () => {
    assert.equal(retryAfterSeconds(1), 1);
    assert.equal(retryAfterSeconds(1000), 1);
    assert.equal(retryAfterSeconds(1001), 2);
  });

  describe('walkBackoff', () => {
    const t0 = new Date('2030-01-01T00:00:00Z');
    let clock: FakeClock;
    beforeEach(() => {
      clock = new FakeClock(t0);
    });

    const walk = (throttle: AuthnThrottle, attempts = acct.free + 8) => walkBackoff({ throttle, flow: 'login', params: acct, clock, attempts, keysFor: () => pwKeys('walk@example.test', IP) });

    it('passes on the real throttle and returns the last attempt time', async () => {
      const last = await walk(new MemoryAuthnThrottle(DEFAULT_THROTTLE_PARAMS));
      assert.equal(last.getTime(), t0.getTime() + backoffSchedule(acct, acct.free + 8).at(-1)!);
    });

    it('passes for distinct accounts behind one ip key', async () => {
      await walkBackoff({ throttle: new MemoryAuthnThrottle(DEFAULT_THROTTLE_PARAMS), flow: 'login', params: ipP, clock, attempts: ipP.free + 11, keysFor: (n) => pwKeys(`stuff${n}@example.test`, IP) });
    });

    it('passes without probes', async () => {
      await walkBackoff({ throttle: new MemoryAuthnThrottle(DEFAULT_THROTTLE_PARAMS), flow: 'login', params: acct, clock, attempts: 9, probeEarly: false, keysFor: () => pwKeys('walk@example.test', IP) });
    });

    it('fails on a throttle that never refuses', async () => {
      await assert.rejects(walk(new Open()), assert.AssertionError);
    });
  });
});
