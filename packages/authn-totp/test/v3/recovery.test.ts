import 'mocha';
import assert from 'node:assert/strict';
import { InvalidOperation } from '@spinajs/exceptions';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeClock, MemoryRecoveryCodeStore, totpFromProvisioning } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';
import { MemoryMfaSecretStore } from '../../src/store/index.js';
import type { TotpMfaStep } from '../../src/step/index.js';
import { totpStep } from './support/totp-app.js';

const ALICE: IdentityRef = { type: 'user', id: '00000000-0000-4000-8000-000000000001' };
const SECOND = 1000;

describe('v3 step: recovery codes', () => {
  let clock: FakeClock;
  let store: MemoryRecoveryCodeStore;

  const make = (recoveryCodes?: number) => totpStep({ store: new MemoryMfaSecretStore(), recoveryCodes: store, totp: recoveryCodes === undefined ? {} : { recoveryCodes } });

  async function enrol(step: TotpMfaStep): Promise<{ provisioning: string; codes: readonly string[] }> {
    const { provisioning } = await step.beginEnrolment(ALICE);
    const { recoveryCodes } = await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now()));
    return { provisioning, codes: recoveryCodes ?? [] };
  }

  beforeEach(() => {
    clock = new FakeClock(new Date('2026-10-04T10:00:00Z'));
    clock.install();
    store = new MemoryRecoveryCodeStore();
  });

  afterEach(async () => {
    clock.uninstall();
    await disposeTestApps();
  });

  it('confirmation returns 10 codes, each good once', async () => {
    const step = await make();
    const { codes } = await enrol(step);
    assert.strictEqual(codes.length, 10);
    for (const code of codes) {
      assert.strictEqual(await step.verifyRecovery(ALICE, code), true);
      assert.strictEqual(await step.verifyRecovery(ALICE, code), false);
    }
  });

  it('issues the configured number of codes', async () => {
    const step = await make(3);
    assert.strictEqual((await enrol(step)).codes.length, 3);
    assert.strictEqual((await step.regenerateRecoveryCodes(ALICE)).length, 3);
  });

  it('regeneration voids the old set and the new codes work', async () => {
    const step = await make();
    const { codes } = await enrol(step);
    const fresh = await step.regenerateRecoveryCodes(ALICE);
    assert.strictEqual(fresh.length, 10);
    for (const old of codes) {
      assert.strictEqual(await step.verifyRecovery(ALICE, old), false);
    }
    assert.strictEqual(await step.verifyRecovery(ALICE, fresh[0]), true);
  });

  it('verify refuses a recovery code and does not use it up', async () => {
    const step = await make();
    const { codes } = await enrol(step);
    for (const form of [codes[0], codes[0].replaceAll('-', '')]) {
      assert.strictEqual(await step.verify(ALICE, form), false);
    }
    assert.strictEqual(await step.verifyRecovery(ALICE, codes[0]), true);
  });

  it('verifyRecovery refuses a TOTP code and does not spend it', async () => {
    const step = await make();
    const { provisioning } = await enrol(step);
    clock.advance(30 * SECOND);
    const code = totpFromProvisioning(provisioning, clock.now());
    assert.strictEqual(await step.verifyRecovery(ALICE, code), false);
    assert.strictEqual(await step.verify(ALICE, code), true);
  });

  it('an unconfirmed enrolment has no recovery and spends no code', async () => {
    const step = await make();
    await step.beginEnrolment(ALICE);
    const [code] = await store.issue(ALICE, 1);
    assert.strictEqual(await step.verifyRecovery(ALICE, code), false);
    await assert.rejects(step.regenerateRecoveryCodes(ALICE), InvalidOperation);
    assert.strictEqual(await store.redeem(ALICE, code), true);
  });

  it('without an enrolment verifyRecovery is false and regeneration throws', async () => {
    const step = await make();
    const [code] = await store.issue(ALICE, 1);
    assert.strictEqual(await step.verifyRecovery(ALICE, code), false);
    await assert.rejects(step.regenerateRecoveryCodes(ALICE), InvalidOperation);
  });

  it('disable removes the codes', async () => {
    const step = await make();
    const { codes } = await enrol(step);
    await step.disable(ALICE);
    assert.deepStrictEqual(store.hashes(ALICE), []);
    assert.strictEqual(await step.verifyRecovery(ALICE, codes[0]), false);
    await assert.rejects(step.regenerateRecoveryCodes(ALICE), InvalidOperation);
  });

  it('confirmation voids codes left from an earlier enrolment', async () => {
    const step = await make();
    const [old] = await store.issue(ALICE, 1);
    await enrol(step);
    assert.strictEqual(await step.verifyRecovery(ALICE, old), false);
  });

  it('recoveryCodes 0: none at confirmation or regeneration', async () => {
    const step = await make(0);
    const { provisioning } = await step.beginEnrolment(ALICE);
    assert.deepStrictEqual(await step.confirmEnrolment(ALICE, totpFromProvisioning(provisioning, clock.now())), {});
    assert.deepStrictEqual(await step.regenerateRecoveryCodes(ALICE), []);
    assert.deepStrictEqual(store.hashes(ALICE), []);
  });
});
