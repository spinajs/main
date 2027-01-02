import 'mocha';
import { expect } from 'chai';
import express from 'express';
import { RouteIndex, buildRoutePath, isCsrfExempt } from '@spinajs/http';
import { CsrfOriginGuard } from '@spinajs/authn-http';
import { disposeTestApps } from '@spinajs/testing';

import { OidcController } from '../src/controllers/OidcController.js';
import { provide } from './support/oidc-app.js';
import { world } from './support/world.js';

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
    (mounted as unknown as Record<string, (h: express.RequestHandler) => void>)[String(route.Type)]((_req, _res, next) => next());
    index.add(mounted, controller, route, path);
  }
  root.use(router);
  index.mounted();
  return index;
}

describe('OIDC routes and the CSRF guard (X3)', () => {
  let guard: CsrfOriginGuard;

  beforeEach(async () => {
    const { app } = await world();
    provide(app.container, RouteIndex, mountedRoutes(await app.resolve(OidcController)));
    guard = await app.resolve(CsrfOriginGuard);
  });
  afterEach(disposeTestApps);

  function post(path: string, method = 'POST'): number {
    const req = { method, path, url: path, headers: { host: 'app.example.test', origin: EVIL }, socket: { remoteAddress: '127.0.0.1' }, storage: {} };
    expect(guard.isEnabled()).to.eq(true);
    return guard.onBefore({ req: req as never, res: {} as never, storage: req.storage as never })?.statusCode ?? 200;
  }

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
