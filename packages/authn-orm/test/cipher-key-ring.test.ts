import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import { expect } from 'chai';
import 'mocha';

import { CipherKeyRing, keyRingFrom, mfaKeyFrom } from '../src/mfa/cipher.js';

const K1 = '1'.repeat(64);
const K2 = '2'.repeat(64);
const PATH = 'authn.providerTokens.encryptionKey';

describe('CipherKeyRing', () => {
  it('encrypts under the current key and decrypts by key id', () => {
    const ring = keyRingFrom({ secret: K1 }, PATH);
    const { enc, keyId } = ring.encrypt('user:alice', 'ptok:corp:refresh', 'RT');
    expect(keyId).to.eq(mfaKeyFrom(K1).keyId);
    expect(enc).to.match(/^v1\./);
    expect(ring.decrypt('user:alice', 'ptok:corp:refresh', enc, keyId)).to.eq('RT');
  });

  it('decrypts rows written under a previous key after a rotation', () => {
    const old = keyRingFrom({ secret: K1 }, PATH).encrypt('user:alice', 'ptok:corp:access', 'AT');
    const rotated = keyRingFrom({ secret: K2, previous: [K1] }, PATH);
    expect(rotated.decrypt('user:alice', 'ptok:corp:access', old.enc, old.keyId)).to.eq('AT');
    expect(rotated.encrypt('user:alice', 'ptok:corp:access', 'AT').keyId).to.eq(mfaKeyFrom(K2).keyId);
  });

  it('refuses another purpose or identity (AAD)', () => {
    const ring = keyRingFrom({ secret: K1 }, PATH);
    const { enc, keyId } = ring.encrypt('user:alice', 'ptok:corp:refresh', 'RT');
    expect(() => ring.decrypt('user:alice', 'ptok:corp:access', enc, keyId)).to.throw(InvalidArgument);
    expect(() => ring.decrypt('user:bob', 'ptok:corp:refresh', enc, keyId)).to.throw(InvalidArgument);
  });

  it('names the config path, never the value, when a key is missing or malformed', () => {
    expect(() => keyRingFrom(undefined, PATH)).to.throw(InvalidOption, `${PATH}.secret is not set`);
    expect(() => keyRingFrom({ secret: null }, PATH)).to.throw(InvalidOption, `${PATH}.secret is not set`);
    expect(() => keyRingFrom({ secret: 'nope-secret' }, PATH)).to.throw(InvalidOption, `${PATH}.secret must be 32 bytes`);
    let message = '';
    try {
      keyRingFrom({ secret: 'nope-secret' }, PATH);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).not.to.contain('nope-secret');
    expect(() => keyRingFrom({ secret: K1, previous: ['bad'] }, PATH)).to.throw(InvalidOption, `${PATH}.previous[0] must be 32 bytes`);
  });

  it('names the config path when a row needs an unknown key', () => {
    const other = keyRingFrom({ secret: K2 }, PATH).encrypt('user:alice', 'p', 'x');
    expect(() => keyRingFrom({ secret: K1 }, PATH).decrypt('user:alice', 'p', other.enc, other.keyId)).to.throw(InvalidArgument, `${PATH}.previous`);
  });

  it('is a class whose key material stays out of JSON', () => {
    const ring = new CipherKeyRing(mfaKeyFrom(K1));
    expect(JSON.stringify(ring)).not.to.contain('1111');
  });
});
