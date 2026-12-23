import 'mocha';
import { expect } from 'chai';

import { mfaKeyFrom } from '../src/mfa/cipher.js';

const SEQ = 'Yw3NKWbEM2aRElRI';
const HIGH = 'aQynrxxcIxxX-Lx_';

describe('mfaKeyFrom vectors', () => {
  const accepted: [string, string][] = [
    ['000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', SEQ],
    ['000102030405060708090A0B0C0D0E0F101112131415161718191A1B1C1D1E1F', SEQ],
    ['AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', SEQ],
    ['AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8', SEQ],
    ['+/v7+/v/+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/4=', HIGH],
    ['+/v7+/v/+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/4', HIGH],
    ['-_v7-_v_-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_4', HIGH],
  ];
  for (const [text, keyId] of accepted) {
    it(`accepts ${text}`, () => {
      expect(mfaKeyFrom(text).keyId).to.eq(keyId);
    });
  }

  const refused = ['AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHhB', 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHhC', '+_v7-_v_-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_4', '', 'abc', '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=='];
  for (const text of refused) {
    it(`refuses ${JSON.stringify(text)}`, () => {
      expect(() => mfaKeyFrom(text)).to.throw();
    });
  }
});
