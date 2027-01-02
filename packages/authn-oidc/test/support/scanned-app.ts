/**
 * An app that gets the package only from the scan of its controller directory, after its Configuration resolved. Started as a
 * process with the configuration as JSON; prints what the scan registered and what `GET /auth/oidc/corp` answers.
 */
import { readdirSync } from 'node:fs';
import { Bootstrapper, DI } from '@spinajs/di';
import { createTestApp } from '@spinajs/testing';

import type { OidcRequest } from '../../src/login.js';

const CONTROLLERS = new URL('../../src/controllers/', import.meta.url);
const namesOf = (type: Parameters<typeof DI.RootContainer.getRegisteredTypes>[0]) => DI.RootContainer.getRegisteredTypes(type).map((t) => (t as { name: string }).name);

// The session cookie service refuses to start without a secret.
const config = { http: { cookie: { secret: 'ab'.repeat(32) } }, ...(JSON.parse(process.argv[2]) as Record<string, unknown>) };
const app = await createTestApp({ bootstrap: false, env: 'development', config });
for (const file of readdirSync(CONTROLLERS).filter((f) => f.endsWith('.ts'))) await import(new URL(file, CONTROLLERS).href);

const { AuthnLogoutExtension } = await import('@spinajs/authn-http');
const registered = [...namesOf(Bootstrapper), ...namesOf(AuthnLogoutExtension)];

const { AccountLinkService } = await import('@spinajs/authn');
const { AuthnService, SessionIssuer } = await import('@spinajs/authn/contracts');
for (const type of [AccountLinkService, AuthnService, SessionIssuer]) DI.register(() => ({})).as(type);

const { OidcController } = await import('../../src/controllers/OidcController.js');
const { InvalidConfiguration } = await import('@spinajs/configuration');
const request = { origin: 'http://127.0.0.1', cookies: {}, navigation: false, ctx: { now: new Date(), purpose: 'login' }, session: null } as unknown as OidcRequest;
try {
  const controller = await app.resolve(OidcController);
  const { statusCode } = await controller.begin('corp', {}, request);
  console.log(JSON.stringify({ registered, status: statusCode }));
} catch (e) {
  if (!(e instanceof InvalidConfiguration)) throw e;
  console.log(JSON.stringify({ registered, refused: e.violations.map((v) => v.path) }));
}
process.exit(0);
