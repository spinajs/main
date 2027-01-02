import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { ServerMiddleware } from '@spinajs/http';
import { SessionIssuer } from '@spinajs/authn/contracts';
import { MemorySessionStore, SessionProvider } from '@spinajs/authn-session';

import { startApp, stopApp } from '../app.js';
import { mountedRoutes } from './route-table.js';

const ACCOUNT_ROUTES_V3 = [
  'POST /auth/login',
  'POST /auth/logout',
  'GET /auth',
  'POST /auth/mfa/verify',
  'POST /auth/mfa/recovery',
  'POST /auth/mfa/challenge',
  'POST /auth/reauth',
  'GET /user/sessions',
  'DELETE /user/sessions/:handle',
  'DELETE /user/sessions',
  'GET /auth/active-role',
  'POST /auth/active-role',
  'GET /auth/impersonate',
  'POST /auth/impersonate',
  'DELETE /auth/impersonate',
];

describe('account route table', function () {
  this.timeout(60000);

  before(() => startApp());
  after(stopApp);

  it('the wiring: ClientIp, CsrfOriginGuard and AuthnMiddleware, and authn-session the only session store', async () => {
    const names = (DI.getRegisteredTypes(ServerMiddleware) ?? []).map((t) => t.name);
    expect(names).to.include.members(['ClientIp', 'CsrfOriginGuard', 'AuthnMiddleware']);
    expect(DI.getRegisteredTypes(SessionProvider)).to.deep.eq([MemorySessionStore]);
    const issuer = (await DI.resolve(SessionIssuer)) as unknown as { Store: unknown };
    expect(issuer.Store).to.be.instanceOf(MemorySessionStore);
  });

  it('the test wiring mounts every 3.0 account route and registers no method and path twice', async () => {
    const routes = await mountedRoutes();
    expect(routes).to.include.members(ACCOUNT_ROUTES_V3);
    const twice = routes.filter((r, i) => routes.indexOf(r) !== i);
    expect(twice, routes.join('\n')).to.deep.eq([]);
  });
});
