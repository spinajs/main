import * as chai from 'chai';
import 'mocha';

import { DEFAULT_THROTTLE_PARAMS, THROTTLE_FLOWS } from '../../src/contracts/throttle.js';
import type { ThrottleFlow } from '../../src/contracts/throttle.js';
import { memberDocs } from './source-shape.js';

const expect = chai.expect;

// Strict identity: readonly, optionality and union members must all match.
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const same = <A, B>(ok: Equals<A, B>): Equals<A, B> => ok;

describe('throttle contract', () => {
  it('lists five flows, register last, with its own defaults and no success rule', () => {
    expect(THROTTLE_FLOWS).to.deep.eq(['login', 'mfa', 'reset', 'reauth', 'register']);
    expect(DEFAULT_THROTTLE_PARAMS.register).to.deep.eq({ account: { free: 3, baseDelayMs: 60000, maxDelayMs: 3600000 }, ip: { free: 10, baseDelayMs: 30000, maxDelayMs: 3600000 } });
  });

  it('ThrottleFlow is exactly the five flows', () => {
    same<ThrottleFlow, 'login' | 'mfa' | 'reset' | 'reauth' | 'register'>(true);
  });

  it('the docs of ThrottleKey say that stores hash the value', () => {
    for (const s of ['The caller passes the plain value', 'keyed hash', 'personal data', 'SR-19']) expect(memberDocs('throttle.ts', 'ThrottleKey').value).to.contain(s);
  });
});
