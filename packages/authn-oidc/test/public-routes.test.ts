import 'mocha';
import { expect } from 'chai';

import { OidcController } from '../src/controllers/OidcController.js';

const { Routes: routes } = (Object.create(OidcController.prototype) as OidcController).Descriptor;

describe('OIDC routes are declared public', () => {
  it('declares why on every route, so authz.http.unguardedRoutes: "throw" boots an app that mounts them', () => {
    expect([...routes.keys()].map(String).sort()).to.deep.eq(['backchannelLogout', 'begin', 'beginLink', 'callback', 'reauth', 'unlink']);
    for (const [method, route] of routes) expect(route.Public, String(method)).to.be.a('string').that.is.not.empty;
  });

  it('puts no policy on them, which @Public would contradict', () => {
    for (const [method, route] of routes) expect(route.Policies, String(method)).to.deep.eq([]);
  });
});
