import 'mocha';
import assert from 'node:assert/strict';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeClock, totpFromProvisioning } from '@spinajs/authn-testing';
import { AuthnMfa, AuthnRecoveryCode } from '@spinajs/authn-orm';
import { disposeTestApps } from '@spinajs/testing';
import { TotpMfaStep } from '../../src/step/index.js';
import { sqliteTotpApp } from './support/sqlite.js';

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

  it('enrols, verifies once per code, redeems a recovery code once and disables', async () => {
    const { provisioning } = await step.beginEnrolment(ALICE);
    const { recoveryCodes } = await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now()));
    assert.strictEqual(await step.enrolled(ALICE), true);
    await assert.rejects(step.beginEnrolment(ALICE));

    clock.advance(30 * SECOND);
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
