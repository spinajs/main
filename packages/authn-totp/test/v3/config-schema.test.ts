import 'mocha';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { MfaEnrolmentService } from '@spinajs/authn/contracts';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AUTHN_TOTP_CONFIGURATION_SCHEMA } from '../../src/schema.js';
import shipped from '../../src/config/authn-totp.js';
import { FakeMfaStep } from '@spinajs/authn-testing';
import { DI } from '@spinajs/di';
import '@spinajs/log';

import { MemoryMfaSecretStore } from '../../src/store/index.js';
import { TotpMfaStep } from '../../src/step/index.js';
import { TotpService } from '../../src/service/index.js';
import { totpApp, totpStep, withoutLoginService } from './support/totp-app.js';
import { TOTP_DEFAULTS } from './support/totp-defaults.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_TOTP_CONFIGURATION_SCHEMA];
const bad = (authn: Record<string, unknown>) => configurationViolations({ schemas: SCHEMAS, config: { authn } });
const KEY = randomBytes(32).toString('hex');
const OLD = randomBytes(32).toString('base64url');

describe('authn.mfa.totp, authn.mfa.encryptionKey and authn.freshAuth through the schema', () => {
  afterEach(disposeTestApps);

  describe('defaults', () => {
    it('registers the authn.mfa.totp fragment at import', () => {
      assert.strictEqual(AUTHN_TOTP_CONFIGURATION_SCHEMA.$configurationModule, 'authn.mfa.totp');
      assert.ok(DI.get(Array.ofType<unknown>('__configurationSchema__'))?.includes(AUTHN_TOTP_CONFIGURATION_SCHEMA));
    });

    it('the shipped file sets no MFA step and no encryption key, the schemas fill the rest', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: shipped });
      assert.deepStrictEqual(configuration.get('authn.mfa.steps'), []);
      assert.strictEqual(configuration.get('authn.mfa.encryptionKey'), undefined);
      assert.deepStrictEqual(configuration.get('authn.mfa.totp'), { ...TOTP_DEFAULTS });
      assert.strictEqual(configuration.get('authn.freshAuth.maxAgeSeconds'), 300);
    });

    it('keeps a configured value and fills the rest', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { mfa: { totp: { issuer: 'Acme', digits: 8 } } } } });
      assert.deepStrictEqual(configuration.get('authn.mfa.totp'), { ...TOTP_DEFAULTS, issuer: 'Acme', digits: 8 });
    });
  });

  describe('violations', () => {
    describe('names the bad totp key', () => {
      const cases: [Record<string, unknown>, string][] = [
        [{ issuer: '' }, 'authn.mfa.totp.issuer'],
        [{ algorithm: '' }, 'authn.mfa.totp.algorithm'],
        [{ algorithm: 'sha-256' }, 'authn.mfa.totp.algorithm'],
        [{ algorithm: 'MD5' }, 'authn.mfa.totp.algorithm'],
        [{ digits: 5 }, 'authn.mfa.totp.digits'],
        [{ digits: 11 }, 'authn.mfa.totp.digits'],
        [{ period: 0 }, 'authn.mfa.totp.period'],
        [{ period: 301 }, 'authn.mfa.totp.period'],
        [{ window: -1 }, 'authn.mfa.totp.window'],
        [{ window: 11 }, 'authn.mfa.totp.window'],
        [{ recoveryCodes: -1 }, 'authn.mfa.totp.recoveryCodes'],
        [{ recoveryCodes: 101 }, 'authn.mfa.totp.recoveryCodes'],
        [{ period: 30.5 }, 'authn.mfa.totp.period'],
        [{ perod: 60 }, 'authn.mfa.totp.perod'],
      ];
      for (const [totp, path] of cases) {
        it(`${JSON.stringify(totp)} at ${path}`, async () => {
          assert.ok((await bad({ mfa: { totp } })).includes(path));
        });
      }
    });

    describe('accepts the limits and the three algorithms', () => {
      for (const totp of [{ digits: 6, period: 1, window: 0, recoveryCodes: 0 }, { digits: 10, period: 300, window: 10, recoveryCodes: 100 }, { algorithm: 'SHA256' }, { algorithm: 'SHA512' }]) {
        it(JSON.stringify(totp), async () => {
          assert.deepStrictEqual(await bad({ mfa: { totp } }), []);
        });
      }
    });

    it('names the bad encryption key, current or previous', async () => {
      assert.ok((await bad({ mfa: { encryptionKey: { secret: 'short' } } })).includes('authn.mfa.encryptionKey.secret'));
      assert.ok((await bad({ mfa: { encryptionKey: { secret: 'g'.repeat(64) } } })).includes('authn.mfa.encryptionKey.secret'));
      assert.ok((await bad({ mfa: { encryptionKey: { secret: KEY, previous: [OLD, 'short'] } } })).includes('authn.mfa.encryptionKey.previous.1'));
      assert.ok((await bad({ mfa: { encryptionKey: { secret: KEY, previous: OLD } } })).includes('authn.mfa.encryptionKey.previous'));
    });

    it('accepts a key as hex, base64 or base64url, and null', async () => {
      const bytes = randomBytes(32);
      for (const secret of [KEY, bytes.toString('base64'), bytes.toString('base64url'), null]) {
        assert.deepStrictEqual(await bad({ mfa: { encryptionKey: { secret, previous: [OLD] } } }), [], String(secret));
      }
    });

    it('names a freshAuth lifetime that is not a positive integer', async () => {
      for (const maxAgeSeconds of [0, -5, 1.5]) assert.ok((await bad({ freshAuth: { maxAgeSeconds } })).includes('authn.freshAuth.maxAgeSeconds'), String(maxAgeSeconds));
    });
  });

  describe('through @Config', () => {
    withoutLoginService();

    it('TotpMfaStep builds its options and key ring from the booted configuration', async () => {
      const step = await totpStep({ store: new MemoryMfaSecretStore(), totp: { issuer: 'Acme', digits: 8 } });
      const { provisioning } = await step.beginEnrolment({ type: 'user', id: 'u1' });
      assert.strictEqual(new URL(provisioning).searchParams.get('issuer'), 'Acme');
      assert.strictEqual(new URL(provisioning).searchParams.get('digits'), '8');
    });

    it('TotpService, the registered MfaEnrolmentService, is enabled while the steps list TotpMfaStep itself and an encryption key is set', async () => {
      assert.ok(DI.getRegisteredTypes(MfaEnrolmentService).includes(TotpService));
      const step = new TotpMfaStep();
      const subclass = new (class SpecTotpMfaStep extends TotpMfaStep {})();
      const other = new FakeMfaStep({ name: 'totp' });
      const keyed = await (await totpApp()).resolve(TotpService);
      assert.ok(keyed instanceof MfaEnrolmentService);
      assert.strictEqual(keyed.enabled([other, step]), true, 'listed');
      assert.strictEqual(keyed.enabled(new Map([['totp', step]]).values()), true, 'an iterator');
      assert.strictEqual(keyed.enabled([]), false, 'no step');
      assert.strictEqual(keyed.enabled([other]), false, 'another step named totp');
      assert.strictEqual(keyed.enabled([subclass]), false, 'a subclass');
      const unkeyed = await (await totpApp({ encryptionKey: { secret: null } })).resolve(TotpService);
      assert.strictEqual(unkeyed.enabled([step]), false, 'no key');
    });
  });
});
