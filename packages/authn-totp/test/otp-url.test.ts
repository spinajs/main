import 'mocha';
import assert from 'node:assert/strict';

import { buildOtpAuthUrl } from '../src/step/otpauth.js';

const DEFAULTS = {
  issuer: 'Spinajs',
  label: 'user',
  algorithm: 'SHA1' as const,
  digits: 6,
  period: 30,
};

describe('buildOtpAuthUrl', () => {
  it('builds otpauth url from base32 secret with given options', () => {
    const url = buildOtpAuthUrl('JBSWY3DPEHPK3PXP', DEFAULTS);

    assert.match(url, /^otpauth:\/\/totp\//);
    assert.ok(url.includes('secret=JBSWY3DPEHPK3PXP'), url);
    assert.ok(url.includes('issuer=Spinajs'), url);
    assert.ok(url.includes('algorithm=SHA1'), url);
    assert.ok(url.includes('digits=6'), url);
    assert.ok(url.includes('period=30'), url);
    assert.ok(url.includes('user'), url);
  });

  it('names the issuer and the label and keeps the digits, period and algorithm', () => {
    const url = buildOtpAuthUrl('JBSWY3DPEHPK3PXP', { issuer: 'Acme Inc', label: 'jane@acme.example', algorithm: 'SHA256', digits: 8, period: 60 });
    assert.strictEqual(url, 'otpauth://totp/Acme%20Inc:jane%40acme.example?issuer=Acme%20Inc&secret=JBSWY3DPEHPK3PXP&algorithm=SHA256&digits=8&period=60');
  });

  it('normalizes lowercase and whitespace-separated secret', () => {
    const url = buildOtpAuthUrl('jbsw y3dp ehpk 3pxp', DEFAULTS);
    assert.ok(url.includes('secret=JBSWY3DPEHPK3PXP'), url);
  });

  it('passes full otpauth url through untouched', () => {
    const input = 'otpauth://totp/ACME:Alice?issuer=ACME&secret=US3WHSG7X5KAPV27VANWKQHF3SH3HULL&algorithm=SHA1&digits=6&period=30';
    assert.strictEqual(buildOtpAuthUrl(input, DEFAULTS), input);
  });

  it('throws on invalid base32 secret', () => {
    assert.throws(() => buildOtpAuthUrl('not-a-secret-01', DEFAULTS));
  });

  it('throws on empty input', () => {
    assert.throws(() => buildOtpAuthUrl('   ', DEFAULTS));
  });
});
