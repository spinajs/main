import assert from 'node:assert/strict';
import 'mocha';

import { throttleIp } from '../src/index.js';

describe('throttleIp', () => {
  it('maps addresses of one /64 to one network', () => {
    assert.strictEqual(throttleIp('2001:db8::1', 64), '2001:db8::/64');
    assert.strictEqual(throttleIp('2001:db8::ffff', 64), '2001:db8::/64');
    assert.strictEqual(throttleIp('2001:db8:0:0:ffff:ffff:ffff:ffff', 64), '2001:db8::/64');
  });

  it('keeps different /64 networks apart', () => {
    assert.notStrictEqual(throttleIp('2001:db8:0:1::1', 64), throttleIp('2001:db8:0:2::1', 64));
    assert.strictEqual(throttleIp('2001:db8:0:1::1', 64), '2001:db8:0:1::/64');
  });

  it('groups by the configured prefix length', () => {
    assert.strictEqual(throttleIp('2001:db8:0:ff::1', 56), throttleIp('2001:db8::1', 56));
    assert.notStrictEqual(throttleIp('2001:db8:0:ff::1', 64), throttleIp('2001:db8::1', 64));
    assert.strictEqual(throttleIp('2001:db8:0:ff::1', 56), '2001:db8::/56');
    assert.strictEqual(throttleIp('2001:db8:0:100::1', 56), '2001:db8:0:100::/56');
  });

  it('masks inside a hextet', () => {
    assert.strictEqual(throttleIp('2001:db8:abcd:ffff::1', 52), '2001:db8:abcd:f000::/52');
    assert.strictEqual(throttleIp('2001:db8:abcd:ffff::1', 128), '2001:db8:abcd:ffff::1/128');
  });

  it('writes one form for every spelling of an address', () => {
    const forms = ['2001:DB8::1', '2001:0db8:0000:0000:0000:0000:0000:0001', '2001:db8:0:0:0:0:0:1'];
    for (const f of forms) assert.strictEqual(throttleIp(f, 64), '2001:db8::/64', f);
  });

  it('compresses only a run of two or more zero hextets, the first longest run', () => {
    assert.strictEqual(throttleIp('2001:db8:0:1:0:0:0:1', 128), '2001:db8:0:1::1/128');
    assert.strictEqual(throttleIp('2001:0:0:1:0:0:1:1', 128), '2001::1:0:0:1:1/128');
    assert.strictEqual(throttleIp('1:0:2:0:3:0:4:0', 128), '1:0:2:0:3:0:4:0/128');
    assert.strictEqual(throttleIp('::', 64), '::/64');
  });

  it('reads an embedded IPv4 tail and ignores a zone id', () => {
    assert.strictEqual(throttleIp('64:ff9b::192.0.2.33', 64), '64:ff9b::/64');
    assert.strictEqual(throttleIp('fe80::1%eth0', 64), 'fe80::/64');
  });

  it('returns IPv4 unchanged', () => {
    assert.strictEqual(throttleIp('192.0.2.10', 64), '192.0.2.10');
    assert.strictEqual(throttleIp('192.0.2.10', 16), '192.0.2.10');
  });

  it('returns an IPv4-mapped address unchanged', () => {
    assert.strictEqual(throttleIp('::ffff:192.0.2.10', 64), '::ffff:192.0.2.10');
    assert.strictEqual(throttleIp('::ffff:c000:20a', 64), '::ffff:c000:20a');
  });

  it('returns a value that is not an address unchanged', () => {
    assert.strictEqual(throttleIp('unknown', 64), 'unknown');
    assert.strictEqual(throttleIp('2001:db8::g', 64), '2001:db8::g');
  });

  it('refuses a prefix outside 16..128', () => {
    for (const bad of [0, 15, 129, 64.5, Number.NaN]) assert.throws(() => throttleIp('2001:db8::1', bad), /prefix/i, String(bad));
  });
});
