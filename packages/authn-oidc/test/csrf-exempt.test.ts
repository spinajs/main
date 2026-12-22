import 'mocha';
import { expect } from 'chai';
import express from 'express';
import { CsrfGuard, RouteIndex, buildRoutePath, isCsrfExempt } from '@spinajs/http';

import { OidcController } from '../src/controllers/OidcController.js';
import { fakeContainer } from '@spinajs/testing';
import { bindConfigurationContainer } from '@spinajs/configuration';

const EVIL = 'https://evil.example.net';

/** The guard reads exemptions from the RouteIndex: the controller's routes mounted on a router as the server mounts them. */
function mountedRoutes(controller: OidcController): RouteIndex {
  const index = new RouteIndex();
  const root = express.Router();
  index.mount(root);
  const router = express.Router();
  for (const [, route] of controller.Descriptor.Routes) {
    const path = buildRoutePath(controller.BasePath, route);
    const mounted = router.route(path);
    (mounted as unknown as Record<string, (h: express.RequestHandler) => void>)[String(route.InternalType)]((_req, _res, next) => next());
    index.add(mounted, controller, route, path);
  }
  root.use(router);
  index.mounted();
  return index;
}

// The fake container applies no schema defaults, so the http.csrf ones are listed.
const HTTP_CSRF_DEFAULTS = { 'http.csrf.enabled': true, 'http.csrf.allowedOrigins': [], 'http.csrf.exempt': [], 'http.csrf.ambientCookies': [], 'http.controllers.route.prefix': '' };

class MountedGuard extends CsrfGuard {
  constructor() {
    super();
    this.Routes = mountedRoutes(Object.create(OidcController.prototype) as OidcController);
  }
}

function post(path: string, method = 'POST'): number {
  const guard = bindConfigurationContainer(new MountedGuard(), fakeContainer(HTTP_CSRF_DEFAULTS));
  Object.defineProperty(guard, 'Log', { value: { debug: () => undefined } });
  const req = { method, path, url: path, headers: { host: 'app.example.test', origin: EVIL }, socket: { remoteAddress: '127.0.0.1' }, storage: {} };
  expect(guard.isEnabled()).to.eq(true);
  return guard.onBefore({ req: req as never, res: {} as never, storage: req.storage as never })?.statusCode ?? 200;
}

describe('OIDC routes and the CSRF guard (X3)', () => {
  it('back-channel logout is @CsrfExempt: the IdP posts it server to server', () => {
    expect(isCsrfExempt(OidcController.prototype, 'backchannelLogout')).to.eq(true);
    expect(post('/auth/oidc/keycloak/backchannel-logout')).to.eq(200);
  });

  it('the link routes stay checked', () => {
    expect(isCsrfExempt(OidcController.prototype, 'beginLink')).to.eq(false);
    expect(post('/auth/oidc/keycloak/link')).to.eq(403);
    expect(post('/auth/oidc/keycloak/link', 'DELETE')).to.eq(403);
  });
});
