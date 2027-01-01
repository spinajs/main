import 'mocha';
import assert from 'node:assert/strict';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeClock, parseOtpauth, totp } from '@spinajs/authn-testing';
import { UnexpectedServerError } from '@spinajs/exceptions';
import { disposeTestApps } from '@spinajs/testing';
import { cipherKeyRingFrom } from '@spinajs/util/crypto';
import { MemoryMfaSecretStore } from '../../src/store/index.js';
import type { TotpMfaStep } from '../../src/step/index.js';
import { KEY, totpStep } from './support/totp-app.js';
import { totpOpts } from './support/totp-defaults.js';

const OLD_KEY = '+/v7+/v/+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/v7+/4=';
const ALICE: IdentityRef = { type: 'user', id: '00000000-0000-4000-8000-000000000001' };
const BOB: IdentityRef = { type: 'user', id: '00000000-0000-4000-8000-000000000002' };

/**
 * `authn_mfa` rows of earlier versions. The first was made with plain `node:crypto`, the others by `encryptMfaSecret` of
 * authn-orm at bbcfe9abb0. Applications hold such rows, so these texts must never be regenerated.
 */
const ROWS = [
  { name: 'the current key', id: ALICE, keyId: 'Yw3NKWbEM2aRElRI', secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', enc: 'v1.oKGio6Slpqeoqaqr.4UHVLAg2-yMXhWnJrrLEgQ.rFovehz4Ru8nLdeYNCqYjjruCkfLhAY82UZ2zUz7LVE' },
  { name: 'the current key, a random IV', id: ALICE, keyId: 'Yw3NKWbEM2aRElRI', secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', enc: 'v1.rKBt2CfGgnMyXhFz.4vRXWPM7H-Y3ZGWuvWhF3A.wvrcbW4HIybMpWZtfGN7aUNvJA0Lh6zgTgDu3E-MCbM' },
  { name: 'a previous key', id: ALICE, keyId: 'aQynrxxcIxxX-Lx_', secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', enc: 'v1.Gexx5a4sPcZpFQyb.DLSehVxgC9YrROYVZIzhSg.H7Oczg8HtIMyXOu7B11wWG7bAeDpXoby2TtylZl8Cu8' },
  { name: 'an identity with "|", ":" and a non-ASCII letter', id: { type: 'client', id: 'a|b:ż' }, keyId: 'Yw3NKWbEM2aRElRI', secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', enc: 'v1.8y8C_uQU6SFLzWaT.Jve0EUMpuNJtGSyNG42DDw.cybLsB0Xi3qlbjiczbh7fw_0JMVnuIlAIhPiRDd9F2s' },
];

describe('v3 step: stored TOTP secrets', () => {
  const keys = cipherKeyRingFrom({ secret: KEY, previous: [OLD_KEY] }, 'authn.mfa.encryptionKey');
  const options = totpOpts();
  let clock: FakeClock;
  let store: MemoryMfaSecretStore;
  let step: TotpMfaStep;

  beforeEach(async () => {
    clock = new FakeClock(new Date('2026-10-04T10:00:00Z'));
    clock.install();
    store = new MemoryMfaSecretStore();
    step = await totpStep({ store, encryptionKey: { secret: KEY, previous: [OLD_KEY] } });
  });

  afterEach(async () => {
    clock.uninstall();
    await disposeTestApps();
  });

  for (const { name, id, keyId, secret, enc } of ROWS) {
    it(`verifies a code against a row of an earlier version: ${name}`, async () => {
      await store.put(id, 'totp', enc, keyId);
      await store.confirm(id, 'totp', enc);
      assert.strictEqual(await step.verify(id, totp(secret, clock.now(), options)), true);
    });
  }

  it('refuses a row copied from another identity, as a server fault', async () => {
    const [{ keyId, secret, enc }] = ROWS;
    await store.put(BOB, 'totp', enc, keyId);
    await store.confirm(BOB, 'totp', enc);
    await assert.rejects(step.verify(BOB, totp(secret, clock.now(), options)), UnexpectedServerError);
  });

  it('binds a new row to `<identity>|totp`', async () => {
    const { secret } = parseOtpauth((await step.beginEnrolment(ALICE)).provisioning);
    const row = await store.get(ALICE, 'totp');
    assert.ok(row);
    assert.strictEqual(keys.decrypt(`user:${ALICE.id}|totp`, row.secretEnc, row.keyId), secret);
  });
});
