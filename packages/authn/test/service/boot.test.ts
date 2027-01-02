import assert from 'node:assert/strict';
import 'mocha';
import type { IContainer } from '@spinajs/di';
import sinon from 'sinon';

import { AuthnThrottle, DEFAULT_THROTTLE_PARAMS, MemoryAuthnThrottle, MfaPolicy } from '../../src/index.js';
import type { MfaStep } from '../../src/index.js';
import { bind } from '../behaviour/harness.js';
import type { CoreOptions } from '../behaviour/harness.js';
import { bearer, ctx, listed, login, pendingOf, seed, strategy, useCoreApp } from '../support/core-app.js';
import type { CoreApp } from '../support/core-app.js';

const refusing = (interactive: boolean) => listed(strategy('f', { interactive, verify: () => ({ ok: false, reason: 'invalid_credentials' }) }));
const throttleNamed = (service: string) => ({ authn: { throttle: { service } } });
const policyNamed = (service: string) => ({ authn: { mfa: { policy: { service } } } });

describe('DefaultAuthnService: the services a boot takes', function () {
  this.timeout(30000);

  const start = useCoreApp();
  const boot = (opts: CoreOptions = {}, interactive = false): Promise<CoreApp> => start({ strategies: refusing(interactive), ...opts });

  /** The boot fails with one message that holds every text. */
  const fails = (opts: CoreOptions, texts: readonly string[], interactive?: boolean) =>
    assert.rejects(boot(opts, interactive), (e: Error) => {
      for (const text of texts) assert.ok(e.message.includes(text), `"${e.message}" names ${text}`);
      assert.ok(!/undefined|encryptionKey/.test(e.message), e.message);
      return true;
    });

  for (const [label, raw] of [
    ['the throttle named by authn.throttle.service', throttleNamed('OtherThrottle')],
    ['the only throttle besides MemoryAuthnThrottle when authn.throttle.service is unset (K6)', undefined],
  ] as const) {
    it(`takes ${label}`, async () => {
      const other = new MemoryAuthnThrottle(DEFAULT_THROTTLE_PARAMS);
      const attempt = sinon.spy(other, 'attempt');
      const p = await boot({ raw, register: (c) => bind(c, AuthnThrottle, 'OtherThrottle', other) });
      await p.service.authenticate(bearer('x'), ctx());
      assert.strictEqual(attempt.callCount, 1);
      assert.strictEqual(p.attempts.callCount, 0);
    });
  }

  it('takes the MfaPolicy named by authn.mfa.policy.service', async () => {
    class Always extends MfaPolicy {
      async steps(): Promise<ReadonlyMap<string, MfaStep>> {
        return new Map();
      }
      async required(): Promise<readonly string[]> {
        return ['fake'];
      }
    }
    const p = await start({ raw: policyNamed('AlwaysPolicy'), register: (c) => bind(c, MfaPolicy, 'AlwaysPolicy', new Always()) });
    await seed(p);
    pendingOf(await login(p));
  });

  it('fails when authn.throttle.service names a throttle that is not registered', () => fails({ raw: throttleNamed('DbAuthnThrottle') }, ['authn.throttle.service', 'DbAuthnThrottle', 'MemoryAuthnThrottle']));

  it('fails when authn.throttle.service is unset and two throttles besides the memory one are registered', () => {
    const register = (c: IContainer) => {
      for (const name of ['OtherThrottle', 'ThirdThrottle']) bind(c, AuthnThrottle, name, new MemoryAuthnThrottle(DEFAULT_THROTTLE_PARAMS));
    };
    return fails({ register }, ['authn.throttle.service', 'OtherThrottle', 'ThirdThrottle']);
  });

  it('fails on a throttle or an MFA policy whose factory returns nothing, naming it as none', async () => {
    await fails({ raw: throttleNamed('VoidThrottle'), register: (c) => bind(c, AuthnThrottle, 'VoidThrottle', undefined) }, ['authn.throttle.service "VoidThrottle" is not an AuthnThrottle']);
    await fails({ raw: policyNamed('VoidPolicy'), register: (c) => bind(c, MfaPolicy, 'VoidPolicy', undefined) }, ['authn.mfa.policy.service "VoidPolicy" is not an MfaPolicy'], true);
  });

  for (const interactive of [false, true]) {
    describe(interactive ? 'with an interactive strategy' : 'with per-request strategies only', () => {
      for (const service of ['IdentityStore', 'PrincipalFactory', 'SessionIssuer'] as const) {
        it(`fails without the ${service}`, () => fails({ omit: [service] }, [service, 'is not registered at container'], interactive));
      }

      it('fails when the named MfaPolicy or MFA step is not registered', async () => {
        await fails({ raw: policyNamed('NoSuchPolicy') }, ['authn.mfa.policy.service', 'NoSuchPolicy', 'DefaultMfaPolicy'], interactive);
        await fails({ raw: { authn: { mfa: { steps: [{ name: 'gone', service: 'NoSuchStep' }] } } } }, ['authn.mfa.steps', 'NoSuchStep'], interactive);
      });
    });
  }

  it("fails with the MFA policy's own message, before the secrets are checked", () =>
    fails({ raw: { authn: { mfa: { policy: { forceForRoles: ['admin'] } } } } }, ['authn.mfa.policy.forceForRoles needs a RoleSource to read roles, and none is registered'], true));
});
