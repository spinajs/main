import assert from 'node:assert/strict';
import 'mocha';
import { InvalidConfiguration } from '@spinajs/configuration';
import { configurationViolations, createTestApp } from '@spinajs/testing';

import '../../src/register-schema.js';

const STEP = { name: 'fake', service: 'KitMfaStep' };
const KEY = 'k'.repeat(32);

/** An `authn` section, what it is refused for, and the paths of the violations. */
type Row = [authn: Record<string, unknown>, why: string, ...paths: string[]];

const REFUSED: Row[] = [
  [{ audit: 'AuthnAuditRecorder' }, 'a text for a section', 'audit'],
  [{ audit: { typo: 1 } }, 'an unknown key', 'audit.typo'],
  [{ audit: { hashKey: KEY } }, 'a text for a secret', 'audit.hashKey'],
  [{ audit: { hashKey: { secret: 7 } } }, 'a short secret', 'audit.hashKey.secret'],
  [{ audit: { hashKey: { secret: KEY, version: 1 } } }, 'an unknown key of a secret', 'audit.hashKey.version'],
  ...[0, -1, 1.5, 60001, null].map((listenerTimeoutMs): Row => [{ audit: { listenerTimeoutMs } }, `a timeout of ${listenerTimeoutMs}`, 'audit.listenerTimeoutMs']),
  [{ audit: { hashKey: { secret: 'short' }, listenerTimeoutMs: 0, typo: 1 } }, 'every bad value of one boot', 'audit.typo', 'audit.hashKey.secret', 'audit.listenerTimeoutMs'],

  [{ mfa: { steps: 'totp' } }, 'a text for a list', 'mfa.steps'],
  [{ mfa: { steps: null } }, 'null for a list', 'mfa.steps'],
  [{ mfa: { steps: [{ ...STEP, name: '' }] } }, 'an empty step name', 'mfa.steps.0.name'],
  [{ mfa: { steps: [{ ...STEP, name: 'recovery' }] } }, 'the step name that completeMfa reserves', 'mfa.steps.0.name'],
  [{ mfa: { steps: [STEP, { ...STEP, service: 'Other' }] } }, 'a step name listed twice', 'mfa.steps'],
  [{ mfa: { encryptionKey: { secret: {} } } }, 'an object for a secret', 'mfa.encryptionKey.secret'],
  [{ mfa: { policy: { service: '' } } }, 'an empty service name', 'mfa.policy.service'],
  [{ mfa: { policy: { force: 'yes' }, steps: [STEP] } }, 'a force that is no boolean', 'mfa.policy.force'],
  [{ mfa: { policy: { forceForRoles: 'admin' } } }, 'a text for the roles', 'mfa.policy.forceForRoles'],
  [{ mfa: { policy: { forceForRoles: [''] }, steps: [STEP] } }, 'an empty role', 'mfa.policy.forceForRoles.0'],
  [{ mfa: { policy: { methods: 'oidc' } } }, 'a text for the methods', 'mfa.policy.methods'],
  [{ mfa: { policy: { methods: [''] } } }, 'an empty method', 'mfa.policy.methods.0'],
  // Ajv evaluates the `if` on the raw value, before `properties` coerces 'true' or 1 into true.
  ...[true, 'true', 1].map((force): Row => [{ mfa: { policy: { force } } }, `force ${JSON.stringify(force)} without a step`, 'mfa.steps', 'mfa']),
  [{ mfa: { policy: { force: '1' } } }, 'force "1" without a step', 'mfa.steps', 'mfa', 'mfa.policy.force'],
  [{ mfa: { policy: { forceForRoles: ['admin'] } } }, 'forced roles without a step', 'mfa.steps', 'mfa'],

  ...[0, -5, 1.5, 'abc'].map((maxAgeSeconds): Row => [{ freshAuth: { maxAgeSeconds } }, `an age of ${maxAgeSeconds}`, 'freshAuth.maxAgeSeconds']),

  ...[0, 1.5].map((maxMinutes): Row => [{ impersonation: { maxMinutes } }, `a length of ${maxMinutes}`, 'impersonation.maxMinutes']),
  // Not coerced: a null, 0 or 'false' would switch the check off.
  ...['yes', null, 'false'].map((requireMfa): Row => [{ impersonation: { requireMfa } }, `requireMfa ${JSON.stringify(requireMfa)}`, 'impersonation.requireMfa']),
  ...[0, 'true'].map((requirePassword): Row => [{ impersonation: { requirePassword } }, `requirePassword ${JSON.stringify(requirePassword)}`, 'impersonation.requirePassword']),
  [{ impersonation: 'on' }, 'a text for a section', 'impersonation'],

  ...[0, -5, 1.5, 'abc'].map((maxLifetime): Row => [{ session: { expiration: { maxLifetime } } }, `a lifetime of ${maxLifetime}`, 'session.expiration.maxLifetime']),

  [{ linking: { jit: 'maybe' } }, 'a switch that is no boolean', 'linking.jit'],
  [{ linking: 'on' }, 'a text for a section', 'linking'],
  [{ throttle: { service: '' } }, 'an empty service name', 'throttle.service'],
];

describe('authn configuration', () => {
  for (const [authn, why, ...paths] of REFUSED) {
    it(`refuses ${why} at authn.${paths.join(', authn.')}`, async () => {
      assert.deepStrictEqual(
        await configurationViolations({ config: { authn } }),
        paths.map((p) => `authn.${p}`),
      );
    });
  }

  for (const force of [false, 'false', 0]) {
    it(`takes mfa.policy.force ${JSON.stringify(force)} without a step, as false`, async () => {
      const app = await createTestApp({ scope: 'child', bootstrap: false, config: { authn: { mfa: { policy: { force } } } } });
      try {
        assert.strictEqual(app.config.get('authn.mfa.policy.force'), false);
      } finally {
        await app.dispose();
      }
    });
  }

  it('names no refused value', async () => {
    const secret = 'hunter2-hunter2';
    for (const audit of [{ hashKey: { secret } }, { hashKey: secret }, { listenerTimeoutMs: secret }, secret]) {
      await assert.rejects(createTestApp({ scope: 'child', bootstrap: false, config: { authn: { audit } } }), (e) => e instanceof InvalidConfiguration && !e.message.includes('hunter2'));
    }
  });
});
