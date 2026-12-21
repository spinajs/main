import { expect } from 'chai';
import { base32Encode } from '@spinajs/util/crypto';
import { newRecoveryCodeSet, normaliseRecoveryCode, showRecoveryCode } from '../src/recovery-codes.js';

describe('recovery codes', () => {
  it('makes distinct codes of 16 base32 characters', () => {
    const codes = newRecoveryCodeSet(10);
    expect(new Set(codes).size).to.eq(10);
    for (const code of codes) expect(code).to.match(/^[A-Z2-7]{16}$/);
  });

  // Codes already stored in authn_recovery_code came from the steps' own encoder, which gave these strings.
  it('encodes 10 bytes as the earlier TOTP and WebAuthn copies did', () => {
    expect(base32Encode(Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]))).to.eq('AAAQEAYEAUDAOCAJ');
    expect(base32Encode(Buffer.from([0xff, 0xfe, 0xfd, 0xfc, 0xfb, 0xfa, 0xf9, 0xf8, 0xf7, 0xf6]))).to.eq('777P37H37L47R57W');
  });

  it('reads back the form it shows, in lower case and with spaces too', () => {
    const [code] = newRecoveryCodeSet(1);
    const shown = showRecoveryCode(code);
    expect(shown).to.match(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
    expect(normaliseRecoveryCode(shown)).to.eq(code);
    expect(normaliseRecoveryCode(` ${shown.toLowerCase()} `)).to.eq(code);
  });

  it('refuses another length, other characters and non-ASCII', () => {
    for (const bad of ['', 'ABCD', 'A'.repeat(17), '1'.repeat(16), 'ß'.repeat(8), 12, null]) expect(normaliseRecoveryCode(bad)).to.eq(null);
  });
});
