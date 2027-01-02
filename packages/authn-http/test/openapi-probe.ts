// Runs in a fresh node process (ts-node/esm), so importing http-swagger leaks into no other suite: boots the v3 account
// app of test/v3-app with the service of every route group and prints the OpenAPI document @spinajs/http-swagger builds.
import { AuthenticationStrategy, IdentityRegistrar, JwsSigner, KeyRegistry, MfaEnrolmentService, PasskeyService, PasswordService, TokenService } from '@spinajs/authn/contracts';
import { CredentialAdminRule } from '@spinajs/authn/hooks';
import type { CredentialAdminVerdict } from '@spinajs/authn/hooks';
import { FakeStrategy } from '@spinajs/authn-testing';
import { DI } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import { SwaggerService } from '@spinajs/http-swagger';

import { bind, bootApp, config, startServer, stopApp } from './v3-app/app.js';

class ProbeCredentialAdminRule extends CredentialAdminRule {
  async allowed(): Promise<CredentialAdminVerdict> {
    return { ok: false, code: 'forbidden' };
  }
}

const accepted = async () => ({ status: 'accepted' });

await bootApp({
  config: { 'authn.keys.assertion.audience': 'https://openapi-probe.example.test' },
  register(c) {
    bind(c, PasswordService, 'ProbePasswordService', () => ({ requestCode: accepted, requestVerification: accepted, redeemVerification: accepted }));
    bind(c, MfaEnrolmentService, 'ProbeMfaEnrolmentService', () => ({ enabled: () => true }));
    for (const service of [IdentityRegistrar, JwsSigner, KeyRegistry, PasskeyService, TokenService]) bind(c, service, `Probe${service.name}`, () => ({}));
    bind(c, AuthenticationStrategy, 'ProbePasskeyStrategy', () => new FakeStrategy({ name: 'passkey', kinds: ['webauthn'], interactive: true, keys: () => [], verify: async () => ({ ok: false, reason: 'invalid_credentials' }) }));
    c.register(ProbeCredentialAdminRule).as(ActionHook);
  },
});
config().set('authn.strategies', [...config().get<object[]>('authn.strategies'), { name: 'passkey', service: 'ProbePasskeyStrategy' }]);
await startServer();
const spec = await (await DI.resolve(SwaggerService)).buildSpec();
process.stdout.write(`<<JSON\n${JSON.stringify(spec)}\nJSON>>\n`);
await stopApp();
process.exit(0);
