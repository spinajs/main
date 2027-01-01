import 'mocha';
import { expect } from 'chai';
import { CONTROLLED_DESCRIPTOR_SYMBOL } from '@spinajs/http';
import type { IControllerDescriptor } from '@spinajs/http';

import { OidcController } from '../src/controllers/OidcController.js';

const { Routes: routes } = Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, OidcController.prototype) as IControllerDescriptor;

describe('OIDC routes are declared public', () => {
  it('declares why on every route, so authz.http.unguardedRoutes: "throw" boots an app that mounts them', () => {
    expect([...routes.keys()].map(String).sort()).to.deep.eq(['backchannelLogout', 'begin', 'beginLink', 'callback', 'reauth', 'unlink']);
    for (const [method, route] of routes) expect(route.Public, String(method)).to.be.a('string').that.is.not.empty;
  });

  it('puts no policy on them, which @Public would contradict', () => {
    for (const [method, route] of routes) expect(route.Policies, String(method)).to.deep.eq([]);
  });
});
