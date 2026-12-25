import 'mocha';
import { expect } from 'chai';
import { randomBytes } from 'node:crypto';
import { AuthnService, AuthnThrottle, MfaEnrolmentService, MfaStep, SessionIssuer } from '@spinajs/authn/contracts';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AUTHN_TOTP_CONFIGURATION_SCHEMA } from '../../src/schema.js';
import shipped from '../../src/config/authn-totp.js';
import { AuthnTotpConfigBootstrapper } from '../../src/bootstrap.js';
import { registeredSchemasAfter } from '../support/registered-schemas.js';
import { FakeMfaStep } from '@spinajs/authn-testing';
import { DI } from '@spinajs/di';
import '@spinajs/log';
import { InvalidOption } from '@spinajs/exceptions';

import { MemoryMfaSecretStore } from '../../src/store/index.js';
import { TotpMfaStep } from '../../src/step/index.js';
import { TotpService } from '../../src/service/index.js';
import { TOTP_DEFAULTS } from './support/totp-defaults.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';
import { bindConfigurationContainer } from '@spinajs/configuration';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_TOTP_CONFIGURATION_SCHEMA];
const bad = (authn: Record<string, unknown>) => configurationViolations({ schemas: SCHEMAS, config: { authn } });
const KEY = randomBytes(32).toString('hex');
const OLD = randomBytes(32).toString('base64url');

describe('authn.mfa.totp, authn.mfa.encryptionKey and authn.freshAuth through the schema', () => {
  afterEach(disposeTestApps);

  describe('defaults', () => {
    it('AuthnTotpConfigBootstrapper registers the authn.mfa.totp fragment', () => {
      expect(AUTHN_TOTP_CONFIGURATION_SCHEMA.$configurationModule).to.eq('authn.mfa.totp');
      expect(registeredSchemasAfter(() => new AuthnTotpConfigBootstrapper().bootstrap())).to.include(AUTHN_TOTP_CONFIGURATION_SCHEMA);
    });

    it('with no user config, the effective authn.mfa.totp equals the defaults of the former single authn schema', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('authn.mfa.totp')).to.deep.eq({ issuer: 'SpinaJS', algorithm: 'SHA1', digits: 6, period: 30, window: 1, recoveryCodes: 10 });
    });

    it('the shipped file sets no MFA step and no encryption key, the app does', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: shipped });
      expect(configuration.get('authn.mfa.steps')).to.deep.eq([]);
      expect(configuration.get('authn.mfa.encryptionKey')).to.eq(undefined);
      expect(configuration.get('authn.mfa.totp')).to.deep.eq({ issuer: 'SpinaJS', algorithm: 'SHA1', digits: 6, period: 30, window: 1, recoveryCodes: 10 });
    });

    it('fills authn.mfa.totp and authn.freshAuth', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('authn.mfa.totp')).to.deep.eq({ ...TOTP_DEFAULTS });
      expect(configuration.get('authn.freshAuth.maxAgeSeconds')).to.eq(300);
    });

    it('keeps a configured value and fills the rest', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { mfa: { totp: { issuer: 'Acme', digits: 8 } } } } });
      expect(configuration.get('authn.mfa.totp')).to.deep.eq({ ...TOTP_DEFAULTS, issuer: 'Acme', digits: 8 });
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
      ];
      for (const [totp, path] of cases) {
        it(`${JSON.stringify(totp)} at ${path}`, async () => {
          expect(await bad({ mfa: { totp } })).to.include(path);
        });
      }
    });

    describe('accepts the limits and the three algorithms', () => {
      for (const totp of [{ digits: 6, period: 1, window: 0, recoveryCodes: 0 }, { digits: 10, period: 300, window: 10, recoveryCodes: 100 }, { algorithm: 'SHA256' }, { algorithm: 'SHA512' }]) {
        it(JSON.stringify(totp), async () => {
          expect(await bad({ mfa: { totp } })).to.deep.eq([]);
        });
      }
    });

    it('names the bad encryption key, current or previous', async () => {
      expect(await bad({ mfa: { encryptionKey: { secret: 'short' } } })).to.include('authn.mfa.encryptionKey.secret');
      expect(await bad({ mfa: { encryptionKey: { secret: 'g'.repeat(64) } } })).to.include('authn.mfa.encryptionKey.secret');
      expect(await bad({ mfa: { encryptionKey: { secret: KEY, previous: [OLD, 'short'] } } })).to.include('authn.mfa.encryptionKey.previous.1');
      expect(await bad({ mfa: { encryptionKey: { secret: KEY, previous: OLD } } })).to.include('authn.mfa.encryptionKey.previous');
    });

    it('accepts a key as hex, base64 or base64url, and null', async () => {
      const bytes = randomBytes(32);
      for (const secret of [KEY, bytes.toString('base64'), bytes.toString('base64url'), null]) {
        expect(await bad({ mfa: { encryptionKey: { secret, previous: [OLD] } } }), String(secret)).to.deep.eq([]);
      }
    });

    it('names a freshAuth lifetime that is not a positive integer', async () => {
      for (const maxAgeSeconds of [0, -5, 1.5]) expect(await bad({ freshAuth: { maxAgeSeconds } }), String(maxAgeSeconds)).to.include('authn.freshAuth.maxAgeSeconds');
    });
  });

  describe('through @Config', () => {
    it('TotpMfaStep builds its options and key ring from the booted configuration', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { mfa: { totp: { issuer: 'Acme', digits: 8 }, encryptionKey: { secret: KEY } } } } });
      const step = bindConfigurationContainer(new TotpMfaStep({ store: new MemoryMfaSecretStore(), identities: null }), child);
      const { provisioning } = await step.beginEnrolment({ type: 'user', id: 'u1' });
      expect(new URL(provisioning).searchParams.get('issuer')).to.eq('Acme');
      expect(new URL(provisioning).searchParams.get('digits')).to.eq('8');
    });

    it('TotpMfaStep refuses to work when no encryption key is set', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      const step = bindConfigurationContainer(new TotpMfaStep({ store: new MemoryMfaSecretStore(), identities: null }), child);
      let error: unknown;
      try {
        await step.beginEnrolment({ type: 'user', id: 'u1' });
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(InvalidOption);
      expect(String(error)).to.contain('authn.mfa.encryptionKey.secret');
    });

    it('TotpService reads the fresh-auth lifetime and lets deps override it', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { freshAuth: { maxAgeSeconds: 120 } } } });
      const service = bindConfigurationContainer(new TotpService(), child) as unknown as { maxAgeSeconds(): number };
      expect(service.maxAgeSeconds()).to.eq(120);
      const seam = bindConfigurationContainer(new TotpService({ maxAgeSeconds: 5 }), child) as unknown as { maxAgeSeconds(): number };
      expect(seam.maxAgeSeconds()).to.eq(5);
    });

    it('TotpService injects its steps and services from the container that resolves it', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      class SpecSessions {}
      class SpecAuthn {}
      class SpecThrottle {}
      class SpecStep extends TotpMfaStep {}
      class SpecService extends TotpService {}
      child.register(SpecSessions).as(SessionIssuer);
      child.register(SpecAuthn).as(AuthnService);
      child.register(SpecThrottle).as(AuthnThrottle);
      child.register(SpecStep).as(MfaStep);
      const service = (await child.resolve(SpecService)) as unknown as { step(): unknown; steps(): readonly unknown[]; sessions(): unknown; authn(): unknown; throttle(): unknown };
      expect(service.step()).to.be.instanceOf(SpecStep);
      expect(service.steps()).to.include(service.step());
      expect(service.sessions()).to.be.instanceOf(SpecSessions);
      expect(service.authn()).to.be.instanceOf(SpecAuthn);
      expect(service.throttle()).to.be.instanceOf(SpecThrottle);
    });

    it('TotpService, the registered MfaEnrolmentService, is enabled while the steps list TotpMfaStep itself and an encryption key is set', async () => {
      expect(DI.getRegisteredTypes(MfaEnrolmentService)).to.include(TotpService);
      const step = new TotpMfaStep({ store: new MemoryMfaSecretStore(), identities: null });
      const subclass = new (class SpecTotpMfaStep extends TotpMfaStep {})({ store: new MemoryMfaSecretStore(), identities: null });
      const other = new FakeMfaStep({ name: 'totp' });
      const keyed = bindConfigurationContainer(new TotpService(), (await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { mfa: { encryptionKey: { secret: KEY } } } } })).container);
      expect(keyed).to.be.instanceOf(MfaEnrolmentService);
      expect(keyed.enabled([other, step]), 'listed').to.eq(true);
      expect(keyed.enabled(new Map([['totp', step]]).values()), 'an iterator').to.eq(true);
      expect(keyed.enabled([]), 'no step').to.eq(false);
      expect(keyed.enabled([other]), 'another step named totp').to.eq(false);
      expect(keyed.enabled([subclass]), 'a subclass').to.eq(false);
      const unkeyed = bindConfigurationContainer(new TotpService(), (await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} })).container);
      expect(unkeyed.enabled([step]), 'no key').to.eq(false);
    });
  });
});
