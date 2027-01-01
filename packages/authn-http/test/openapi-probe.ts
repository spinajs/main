// Runs in a fresh node process (ts-node/esm), so importing http-swagger leaks into no other suite: boots the v3 account
// app of test/v3-app with the service of every route group and prints the OpenAPI document @spinajs/http-swagger builds.
import { AuthenticationStrategy, IdentityRegistrar, JwsSigner, KeyRegistry, MfaEnrolmentService, PasskeyService, PasswordService, TokenService } from '@spinajs/authn/contracts';
import { CredentialAdminRule } from '@spinajs/authn/hooks';
import type { CredentialAdminVerdict } from '@spinajs/authn/hooks';
import { FakeStrategy } from '@spinajs/authn-testing';
import { DI } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import { SwaggerService } from '@spinajs/http-swagger';

import { bind, bootApp, config, startServer, stopApp, switchHooksOn } from './v3-app/app.js';

class ProbeCredentialAdminRule extends CredentialAdminRule {
  async allowed(): Promise<CredentialAdminVerdict> {
    return { ok: false, code: 'forbidden' };
  }
}

await bootApp();
const accepted = async () => ({ status: 'accepted' });
bind(PasswordService, 'ProbePasswordService', () => ({ requestCode: accepted, requestVerification: accepted, redeemVerification: accepted }));
bind(MfaEnrolmentService, 'ProbeMfaEnrolmentService', () => ({ enabled: () => true }));
for (const service of [IdentityRegistrar, JwsSigner, KeyRegistry, PasskeyService, TokenService]) bind(service, `Probe${service.name}`, () => ({}));
bind(AuthenticationStrategy, 'ProbePasskeyStrategy', () => new FakeStrategy({ name: 'passkey', kinds: ['webauthn'], interactive: true, keys: () => [], verify: async () => ({ ok: false, reason: 'invalid_credentials' }) }));
config().set('authn.strategies', [...config().get<object[]>('authn.strategies'), { name: 'passkey', service: 'ProbePasskeyStrategy' }]);
config().set('authn.keys.assertion.audience', 'https://openapi-probe.example.test');
DI.register(ProbeCredentialAdminRule).as(ActionHook);
await switchHooksOn();
await startServer();
const spec = await (await DI.resolve(SwaggerService)).buildSpec();
process.stdout.write(`<<JSON\n${JSON.stringify(spec)}\nJSON>>\n`);
await stopApp();
process.exit(0);
