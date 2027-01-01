import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import { expect } from 'chai';

import { cipherKeyRingFrom } from '../src/crypto/index.js';

const KEY = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const KEY_ID = 'Yw3NKWbEM2aRElRI';

/** Written by the MFA cipher this ring replaces (authn-orm at bbcfe9abb0): stored `authn_mfa` rows have this form. */
const MFA_ROWS = [
  { secret: KEY, keyId: KEY_ID, context: 'user:00000000-0000-4000-8000-000000000001|totp', plain: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', enc: 'v1.rKBt2CfGgnMyXhFz.4vRXWPM7H-Y3ZGWuvWhF3A.wvrcbW4HIybMpWZtfGN7aUNvJA0Lh6zgTgDu3E-MCbM' },
  { secret: '+/v7+/v/+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/4=', keyId: 'aQynrxxcIxxX-Lx_', context: 'user:00000000-0000-4000-8000-000000000001|totp', plain: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', enc: 'v1.Gexx5a4sPcZpFQyb.DLSehVxgC9YrROYVZIzhSg.H7Oczg8HtIMyXOu7B11wWG7bAeDpXoby2TtylZl8Cu8' },
  { secret: KEY, keyId: KEY_ID, context: 'client:a|b:ż|totp', plain: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', enc: 'v1.8y8C_uQU6SFLzWaT.Jve0EUMpuNJtGSyNG42DDw.cybLsB0Xi3qlbjiczbh7fw_0JMVnuIlAIhPiRDd9F2s' },
];
const OTHER_KEY = 'fbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfbfb';
const PATH = 'app.secrets.encryptionKey';
const CONTEXT = 'mailboxes.password|42';
const PLAIN = 'zażółć gęślą jaźń 🔑';

/** Flips one bit of one base64url part of a `v1.<iv>.<tag>.<ct>` text. */
function tamper(enc: string, part: 1 | 2 | 3): string {
  const parts = enc.split('.');
  const bytes = Buffer.from(parts[part], 'base64url');
  bytes[0] ^= 0x01;
  parts[part] = bytes.toString('base64url');
  return parts.join('.');
}

describe('cipher key ring', () => {
  const ring = cipherKeyRingFrom({ secret: KEY }, PATH);

  it('round-trips UTF-8 text as v1.<iv>.<tag>.<ct> with a fresh 12-byte IV and a 16-byte tag', () => {
    const { enc, keyId } = ring.encrypt(CONTEXT, PLAIN);
    expect(ring.decrypt(CONTEXT, enc, keyId)).to.equal(PLAIN);

    const [version, iv, tag, ct, ...rest] = enc.split('.');
    expect(version).to.equal('v1');
    expect([iv, tag, ct].map((p) => Buffer.from(p, 'base64url').length)).to.deep.equal([12, 16, Buffer.byteLength(PLAIN)]);
    expect(rest).to.deep.equal([]);
    expect(ring.encrypt(CONTEXT, PLAIN).enc.split('.')[1]).to.not.equal(iv);
  });

  it('reads rows the MFA cipher wrote, under the same key ids', () => {
    for (const { secret, keyId, context, plain, enc } of MFA_ROWS) {
      const stored = cipherKeyRingFrom({ secret }, PATH);
      expect(stored.currentKeyId).to.equal(keyId);
      expect(stored.decrypt(context, enc, keyId)).to.equal(plain);
    }
  });

  it('refuses another context, a changed text and another key', () => {
    const { enc, keyId } = ring.encrypt(CONTEXT, PLAIN);
    expect(() => ring.decrypt('mailboxes.password|43', enc, keyId)).to.throw(InvalidArgument, 'key and context');
    for (const part of [1, 2, 3] as const) {
      expect(() => ring.decrypt(CONTEXT, tamper(enc, part), keyId), `part ${part}`).to.throw(InvalidArgument, 'key and context');
    }

    const two = cipherKeyRingFrom({ secret: OTHER_KEY, previous: [KEY] }, PATH);
    expect(() => two.decrypt(CONTEXT, enc, two.currentKeyId)).to.throw(InvalidArgument, 'key and context');
  });

  it('refuses a text of another form', () => {
    const { enc, keyId } = ring.encrypt(CONTEXT, PLAIN);
    const [, iv, tag, ct] = enc.split('.');
    const cut = (part: string, bytes: number) => Buffer.from(part, 'base64url').subarray(0, bytes).toString('base64url');
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const unusedBitsSet = tag.slice(0, -1) + alphabet[alphabet.indexOf(tag.slice(-1)) + 1];
    expect(Buffer.from(unusedBitsSet, 'base64url').toString('base64url')).to.equal(tag);
    const bad: unknown[] = [`v1.${iv}.${unusedBitsSet}.${ct}`, '', 'v1', `v2.${iv}.${tag}.${ct}`, `v1.${iv}.${tag}`, `${enc}.x`, `v1.${cut(iv, 8)}.${tag}.${ct}`, `v1.${iv}.${cut(tag, 12)}.${ct}`, `v1.${iv}.${tag}.`, `v1.${iv}+.${tag}.${ct}`, 42, null, undefined];
    for (const text of bad) {
      expect(() => ring.decrypt(CONTEXT, text as string, keyId), inspect(text)).to.throw(InvalidArgument, 'v1.<iv>.<tag>.<ct>');
    }
  });

  it('refuses an empty or non-string context or plain text', () => {
    const { enc, keyId } = ring.encrypt(CONTEXT, PLAIN);
    for (const bad of ['', undefined, 42] as string[]) {
      expect(() => ring.encrypt(bad, PLAIN), inspect(bad)).to.throw(InvalidArgument, 'context');
      expect(() => ring.encrypt(CONTEXT, bad), inspect(bad)).to.throw(InvalidArgument, 'plain');
      expect(() => ring.decrypt(bad, enc, keyId), inspect(bad)).to.throw(InvalidArgument, 'context');
    }
  });

  it('writes under the current key and reads rows of a previous one', () => {
    const { enc, keyId } = ring.encrypt(CONTEXT, PLAIN);
    const rotated = cipherKeyRingFrom({ secret: OTHER_KEY, previous: [KEY] }, PATH);
    expect(rotated.currentKeyId).to.not.equal(keyId);
    expect(rotated.decrypt(CONTEXT, enc, keyId)).to.equal(PLAIN);
    expect(rotated.encrypt(CONTEXT, PLAIN).keyId).to.equal(rotated.currentKeyId);
  });

  it('names the config path for a key id it does not hold', () => {
    const { enc } = ring.encrypt(CONTEXT, PLAIN);
    expect(() => ring.decrypt(CONTEXT, enc, 'retired')).to.throw(InvalidArgument, `no configured key has the id "retired"; add it to ${PATH}.previous`);
  });

  it('gives one key id for every accepted form of a key', () => {
    const HIGH_ID = 'aQynrxxcIxxX-Lx_';
    const accepted: [string, string][] = [
      [KEY, KEY_ID],
      [KEY.toUpperCase(), KEY_ID],
      ['AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=', KEY_ID],
      ['AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8', KEY_ID],
      ['+/v7+/v/+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/4=', HIGH_ID],
      ['+/v7+/v/+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/4', HIGH_ID],
      ['-_v7-_v_-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_4', HIGH_ID],
    ];
    for (const [secret, keyId] of accepted) {
      expect(cipherKeyRingFrom({ secret }, PATH).currentKeyId, secret).to.equal(keyId);
    }
  });

  it('names a missing or bad key by its config path, never by its value', () => {
    for (const options of [undefined, { secret: null }, { secret: '' }]) {
      expect(() => cipherKeyRingFrom(options, PATH), inspect(options)).to.throw(InvalidOption, `${PATH}.secret is not set`);
    }
    expect(() => cipherKeyRingFrom({ secret: KEY, previous: OTHER_KEY as unknown as string[] }, PATH)).to.throw(InvalidOption, `${PATH}.previous must be a list`);

    const short = KEY.slice(2);
    const refusal = (options: { secret: string; previous?: string[] }): string => {
      try {
        cipherKeyRingFrom(options, PATH);
      } catch (err) {
        expect(err).to.be.instanceOf(InvalidOption);
        return (err as Error).message;
      }
      throw new Error('the key was accepted');
    };
    expect(refusal({ secret: short })).to.contain(`${PATH}.secret must be 32 bytes`).and.not.contain(short);
    expect(refusal({ secret: KEY, previous: [OTHER_KEY, short] })).to.contain(`${PATH}.previous[1] must be 32 bytes`).and.not.contain(short);
    expect(refusal({ secret: KEY, previous: [undefined as unknown as string] })).to.contain(`${PATH}.previous[0] must be 32 bytes`);
  });

  it('shows only the current key id in JSON and in inspect', () => {
    const secret = randomBytes(32).toString('hex');
    const two = cipherKeyRingFrom({ secret, previous: [KEY] }, PATH);
    expect(JSON.parse(JSON.stringify(two))).to.deep.equal({ currentKeyId: two.currentKeyId });
    expect(inspect(two, { depth: 5, showHidden: true })).to.equal(`CipherKeyRing { currentKeyId: '${two.currentKeyId}' }`);
  });
});
