import 'mocha';
import { expect } from 'chai';
import { fingerprintOf, idempotencyKey } from '../src/index.js';

describe('idempotency key vectors', () => {
  it('keeps the key and the fingerprint of fixed input', () => {
    expect(idempotencyKey({ namespace: 'orders', principal: 'user:1' }, 'k-1')).to.eq('6b31bd3b8c08cd60f67a2cf0beffd0d125e3d4f63b92b960285e514af278a1ca');
    expect(idempotencyKey({ namespace: 'orders', parts: ['tenant:a', 'zażółć'] }, '\u{1F600}')).to.eq('f6a1aadd58e753c82b90993a27753e7ea35d8d0c8e06764f45a9de7a92cef4fb');
    expect(fingerprintOf('{"a":1}')).to.eq('015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862');
    expect(fingerprintOf('zażółć \u{1F600}')).to.eq('d94daf070e855f537aa0d2655fc9a9815a4432dbcf26fd729000a3c386148aec');
    expect(fingerprintOf(new Uint8Array([0, 1, 2, 255]))).to.eq('3d1f57c984978ef98a18378c8166c1cb8ede02c03eeb6aee7e2f121dfeee3e56');
    expect(fingerprintOf(new Uint8Array([9, 0, 1, 2, 255, 9]).subarray(1, 5))).to.eq('3d1f57c984978ef98a18378c8166c1cb8ede02c03eeb6aee7e2f121dfeee3e56');
  });
});
