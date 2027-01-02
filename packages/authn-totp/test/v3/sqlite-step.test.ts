import 'mocha';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { base32Decode, FakeClock, parseOtpauth, totpFromProvisioning } from '@spinajs/authn-testing';
import { AuthnMfa, AuthnRecoveryCode } from '@spinajs/authn-orm';
import { disposeTestApps } from '@spinajs/testing';
import { cipherKeyRingFrom } from '@spinajs/util/crypto';
import { TotpMfaStep } from '../../src/step/index.js';
import { sqliteTotpApp } from './support/sqlite.js';
import { KEY } from './support/totp-app.js';

const ALICE: IdentityRef = { type: 'user', id: '00000000-0000-4000-8000-000000000001' };
const START = new Date('2026-10-04T10:00:00Z');
const SECOND = 1000;

describe('v3 step: TotpMfaStep on the stores of authn-orm (sqlite)', function () {
  this.timeout(30000);
  let clock: FakeClock;
  let step: TotpMfaStep;

  beforeEach(async () => {
    step = await (await sqliteTotpApp()).resolve(TotpMfaStep);
    clock = new FakeClock(START);
    clock.install();
  });

  afterEach(async () => {
    clock.uninstall();
    await disposeTestApps();
  });

  it('SR-09 TOTP secret encrypted at rest', async () => {
    const { provisioning } = await step.beginEnrolment(ALICE);
    const { secret } = parseOtpauth(provisioning);
    const seed = base32Decode(secret);
    const forms = [secret.toUpperCase(), secret.toLowerCase(), seed.toString('hex'), seed.toString('hex').toUpperCase(), seed.toString('base64'), seed.toString('base64url')];
    const checkRow = async (when: string) => {
      const rows = await AuthnMfa.query();
      assert.strictEqual(rows.length, 1, when);
      assert.strictEqual(rows[0].key_id, cipherKeyRingFrom({ secret: KEY }, 'authn.mfa.encryptionKey').currentKeyId, when);
      const text = JSON.stringify(rows);
      for (const form of forms) {
        assert.ok(!text.includes(form), `${when}: the row holds the seed as ${form}`);
      }
    };

    await checkRow('after begin');
    const { recoveryCodes } = await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now()));
    await checkRow('after confirm');

    const codes = await AuthnRecoveryCode.query();
    assert.strictEqual(codes.length, 10);
    for (const row of codes) {
      assert.match(row.code_hash, /^[0-9a-f]{64}$/);
    }
    const stored = JSON.stringify(codes);
    for (const shown of recoveryCodes ?? []) {
      const normalised = shown.replace(/-/g, '');
      assert.ok(!stored.includes(shown) && !stored.includes(normalised), 'no recovery code in clear');
    }
    assert.deepStrictEqual(codes.map((r) => r.code_hash).sort(), (recoveryCodes ?? []).map((c) => createHash('sha256').update(c.replace(/-/g, ''), 'utf8').digest('hex')).sort());
  });

  it('enrols, verifies once per code, redeems a recovery code once and disables', async () => {
    const { provisioning } = await step.beginEnrolment(ALICE);
    const { recoveryCodes } = await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now()));
    assert.strictEqual(await step.enrolled(ALICE), true);
    await assert.rejects(step.beginEnrolment(ALICE));

    clock.tick(30 * SECOND);
    const code = totpFromProvisioning(provisioning, clock.now());
    assert.strictEqual(await step.verify(ALICE, code), true);
    assert.strictEqual(await step.verify(ALICE, code), false);

    assert.strictEqual(await step.verifyRecovery(ALICE, recoveryCodes![0]), true);
    assert.strictEqual(await step.verifyRecovery(ALICE, recoveryCodes![0]), false);

    await step.disable(ALICE);
    assert.strictEqual(await step.enrolled(ALICE), false);
    assert.deepStrictEqual(await AuthnMfa.query(), []);
    assert.deepStrictEqual(await AuthnRecoveryCode.query(), []);
  });

  it('a begin that lands after a confirmation leaves the confirmed row alone', async () => {
    const { provisioning } = await step.beginEnrolment(ALICE);
    const code = totpFromProvisioning(provisioning, clock.now());
    const [confirmed, begun] = await Promise.allSettled([step.confirmEnrolment(ALICE, code), step.beginEnrolment(ALICE)]);
    const row = (await AuthnMfa.query())[0];
    if (confirmed.status === 'fulfilled') {
      assert.strictEqual(begun.status, 'rejected');
      assert.ok(row.confirmed_at);
    } else {
      assert.strictEqual(begun.status, 'fulfilled');
      assert.ok(!row.confirmed_at);
    }
  });
});
