import * as chai from 'chai';
import 'mocha';

import type { Decision } from '@spinajs/authz';
import { InvalidArgument } from '@spinajs/exceptions';

import { aclExpiry } from '../src/acl/shared.js';
import { validNow } from '../src/middleware/decide.js';
import { signingUntil } from '../src/middleware/signed-url.js';

const expect = chai.expect;

const NOW = new Date('2030-01-01T00:00:00.000Z');
const withUntil = (validUntil: unknown): Decision => ({ validUntil }) as unknown as Decision;

describe('date guards of the fs checks', () => {
  it('validNow keeps a valid Date and replaces anything else with the system time', () => {
    const valid = new Date('2031-02-03T04:05:06.000Z');
    expect(validNow(valid)).to.equal(valid);
    for (const bad of [new Date(Number.NaN), '2031-02-03', 1_900_000_000_000, null, undefined]) {
      const out = validNow(bad);
      expect(out).to.be.instanceOf(Date);
      expect(Number.isNaN(out.getTime())).to.equal(false);
      expect(out).to.not.equal(bad);
    }
  });

  it('aclExpiry passes null and undefined as null, a valid Date as itself, and refuses the rest', () => {
    const valid = new Date('2031-02-03T04:05:06.000Z');
    expect(aclExpiry(undefined)).to.equal(null);
    expect(aclExpiry(null)).to.equal(null);
    expect(aclExpiry(valid)).to.equal(valid);
    for (const bad of [new Date(Number.NaN), '2031-02-03', 1_900_000_000_000, {}]) {
      expect(() => aclExpiry(bad)).to.throw(InvalidArgument);
    }
  });

  it('signingUntil takes a decision validUntil only when it is a valid Date', () => {
    const cap = new Date(NOW.getTime() + 60_000);
    const defaultUntil = NOW.getTime() + 900_000;
    expect(signingUntil({ now: NOW, decisions: [withUntil(cap)] }).toMillis()).to.equal(cap.getTime());
    for (const bad of [new Date(Number.NaN), cap.toISOString(), cap.getTime(), null, undefined]) {
      expect(signingUntil({ now: NOW, decisions: [withUntil(bad)] }).toMillis()).to.equal(defaultUntil);
    }
  });
});
