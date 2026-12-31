import * as chai from 'chai';
import 'mocha';

import { IpIn } from '../../src/index.js';
import { principal } from '../engine/fakes.js';

const expect = chai.expect;

describe('conditions: ip.in range vectors', () => {
  const f = new IpIn();
  const inRanges = (cidrs: unknown, ip: unknown) => f.evaluateKleene({ cidrs }, { principal: principal('user', 'alice'), env: { ip } });

  const vectors: readonly [string, string, boolean | undefined][] = [
    ['10.0.0.0/8', '10.255.255.255', true],
    ['10.0.0.0/8', '9.255.255.255', false],
    ['192.168.0.0/16', '192.168.200.1', true],
    ['172.16.0.0/12', '172.32.0.1', false],
    ['203.0.113.5', '203.0.113.5', true],
    ['203.0.113.5/32', '203.0.113.6', false],
    ['2001:db8::/32', '2001:db8:ffff::1', true],
    ['2001:db8::/32', '2001:db9::', false],
    ['fd00::/8', 'fd12:3456::1', true],
    ['::1', '::1', true],
    ['::ffff:10.0.0.0/104', '10.9.9.9', true],
    ['64:ff9b::192.0.2.0/120', '64:ff9b::192.0.2.255', true],
    ['64:ff9b::192.0.2.0/120', '64:ff9b::192.0.3.0', false],
    ['10.0.0.1/8', '10.0.0.1', undefined],
    ['2001:db8::1/32', '2001:db8::1', undefined],
    ['fe80::1%eth0', 'fe80::1', undefined],
    ['10.0.0.0/33', '10.0.0.1', undefined],
    ['10.0.0.0/8/8', '10.0.0.1', undefined],
    ['10.0.0.0/08x', '10.0.0.1', undefined],
  ];

  for (const [range, ip, expected] of vectors) {
    it(`${range} against ${ip} is ${String(expected)}`, () => {
      expect(inRanges([range], ip)).to.equal(expected);
    });
  }
});
