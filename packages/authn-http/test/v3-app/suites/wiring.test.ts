import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { ServerMiddleware } from '@spinajs/http';
import { SessionIssuer } from '@spinajs/authn/contracts';
import { MemorySessionStore, SessionProvider } from '@spinajs/authn-session';

import { startApp, stopApp } from '../app.js';

describe('the wiring of the test app', function () {
  this.timeout(60000);

  before(() => startApp());
  after(stopApp);

  it('ClientIp, CsrfOriginGuard and AuthnMiddleware, and authn-session the only session store', async () => {
    const names = (DI.getRegisteredTypes(ServerMiddleware) ?? []).map((t) => t.name);
    expect(names).to.include.members(['ClientIp', 'CsrfOriginGuard', 'AuthnMiddleware']);
    expect(DI.getRegisteredTypes(SessionProvider)).to.deep.eq([MemorySessionStore]);
    const issuer = (await DI.resolve(SessionIssuer)) as unknown as { Store: unknown };
    expect(issuer.Store).to.be.instanceOf(MemorySessionStore);
  });
});
