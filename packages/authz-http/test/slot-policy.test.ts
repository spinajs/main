import 'mocha';
import { expect } from 'chai';
import { Config } from '@spinajs/configuration';
import { DI, NewInstance } from '@spinajs/di';
import { BaseController, BasePath, Get, Ok, Policy, RouteRegistrationException } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { Log, Logger } from '@spinajs/log';
import { testHost } from '@spinajs/authz-testing';

import { SlotAccessContributor, SlotAccessPolicy, skipsAuthInDevelopment } from '../src/index.js';
import type { SlotSettings } from '../src/index.js';
import { createDomain } from './support/domain.js';
import type { TestDomain } from './support/domain.js';
import { startApp, stopApp } from './support/app.js';
import type { TestApp } from './support/app.js';

@NewInstance()
class DemoAccessPolicy extends SlotAccessPolicy {
  protected readonly module = 'demo';

  @Logger('Security')
  protected Log: Log;

  @Config('demo.auth.policies', { defaultValue: {} })
  protected Policies: Record<string, string>;

  @Config('demo.auth.permissions', { defaultValue: {} })
  protected Permissions: Record<string, string | string[]>;

  @Config('demo.auth.domain', { defaultValue: 'root' })
  protected Domain: string;

  @Config('demo.auth.skipInDevelopment')
  protected SkipInDevelopment: unknown;

  @Config('configuration.isProduction')
  protected IsProduction: unknown;

  @Config('demo.endpoints', { defaultValue: {} })
  protected Endpoints: Record<string, { enabled?: boolean } | undefined>;

  protected slotSettings(): SlotSettings {
    return { policies: this.Policies, permissions: this.Permissions, domain: this.Domain, skipInDevelopment: this.SkipInDevelopment, isProduction: this.IsProduction, endpoints: this.Endpoints };
  }
}

@NewInstance()
class ServiceAdmittingPolicy extends DemoAccessPolicy {
  protected admitsUnauthenticated(req: Request): boolean {
    return req.storage.Principal?.type === 'service';
  }
}

@BasePath('slot-demo')
class SlotRoutes extends BaseController {
  @Get('plain')
  @Policy(DemoAccessPolicy, 'read')
  public plain() {
    return new Ok({ ok: true });
  }

  @Get('admitting')
  @Policy(ServiceAdmittingPolicy, 'read')
  public admitting() {
    return new Ok({ ok: true });
  }
}

class DemoContributor extends SlotAccessContributor {
  protected readonly module = 'demo';

  protected slotSettings() {
    return { policies: { read: 'AccessPolicy', other: 'SomePolicy' }, permissions: { read: ['demo:read', 'demo:list'] }, domain: 'root' };
  }
}

const DEMO_AUTH = { policies: { read: 'AccessPolicy', broken: 'NoSuchPolicy', self: 'DemoAccessPolicy', bare: 'AccessPolicy' }, permissions: { read: 'demo:read' }, domain: 'root' };

describe('SlotAccessPolicy', () => {
  before(async () => {
    const cfg = await testHost.installHost();
    cfg.set(['demo', 'auth'], DEMO_AUTH);
  });

  after(() => testHost.uninstallHost());

  it('names the missing slot key with the module prefix', () => {
    expect(() => DI.resolve(DemoAccessPolicy, ['nothing'])).to.throw(RouteRegistrationException, /demo\.auth\.policies\.nothing/);
  });

  it('refuses a slot naming an unregistered policy or the slot policy itself', () => {
    expect(() => DI.resolve(DemoAccessPolicy, ['broken'])).to.throw(/demo\.auth\.policies\.broken names NoSuchPolicy/);
    expect(() => DI.resolve(DemoAccessPolicy, ['self'])).to.throw(/must not name DemoAccessPolicy itself/);
  });

  it("refuses an 'AccessPolicy' slot without a permission entry", () => {
    expect(() => DI.resolve(DemoAccessPolicy, ['bare'])).to.throw(RouteRegistrationException, /demo\.auth\.permissions\.bare must be a permission name/);
  });

  it('refuses every endpoint while the module has no configuration, or an empty one', () => {
    const cfg = testHost.config();
    try {
      cfg.unset(['demo', 'auth']);
      expect(() => DI.resolve(DemoAccessPolicy, ['read']), 'no configuration').to.throw(RouteRegistrationException, /demo\.auth\.policies\.read must name a policy, but it is not set/);
      cfg.set(['demo', 'auth'], { policies: {}, permissions: {} });
      expect(() => DI.resolve(DemoAccessPolicy, ['read']), 'an empty configuration').to.throw(RouteRegistrationException, /demo\.auth\.policies\.read must name a policy, but it is not set/);
    } finally {
      cfg.set(['demo', 'auth'], DEMO_AUTH);
    }
  });

  it('resolves an endpoint turned off without reading its slot', () => {
    const cfg = testHost.config();
    try {
      cfg.set(['demo', 'endpoints'], { nothing: { enabled: false }, broken: { enabled: false }, bare: { enabled: true } });
      expect(() => DI.resolve(DemoAccessPolicy, ['nothing']), 'no slot').to.not.throw();
      expect(() => DI.resolve(DemoAccessPolicy, ['broken']), 'a slot naming an unregistered policy').to.not.throw();
      expect(() => DI.resolve(DemoAccessPolicy, ['bare']), 'enabled: true still reads the slot').to.throw(RouteRegistrationException, /demo\.auth\.permissions\.bare/);
    } finally {
      cfg.unset(['demo', 'endpoints']);
    }
  });

  it('resolves an AccessPolicy slot', () => {
    expect(() => DI.resolve(DemoAccessPolicy, ['read'])).to.not.throw();
  });

  it('contributes the permissions of AccessPolicy slots only, for its domain only', () => {
    const c = new DemoContributor();
    expect(c.contribute('root').permissionRefs?.map((r) => [r.permission, r.source])).to.deep.eq([
      ['demo:read', 'demo.auth.permissions.read'],
      ['demo:list', 'demo.auth.permissions.read'],
    ]);
    expect(c.contribute('other').permissionRefs).to.deep.eq([]);
  });

  it('skips in development only for the exact flag, a development env and no production flag', () => {
    expect(skipsAuthInDevelopment({ skipInDevelopment: true, isProduction: false }, { APP_ENV: 'development' })).to.eq(true);
    expect(skipsAuthInDevelopment({ skipInDevelopment: 'true', isProduction: false }, { APP_ENV: 'development' })).to.eq(false);
    expect(skipsAuthInDevelopment({ skipInDevelopment: true, isProduction: true }, { APP_ENV: 'development' })).to.eq(false);
    expect(skipsAuthInDevelopment({ skipInDevelopment: true, isProduction: false }, {})).to.eq(false);
  });
});

describe('SlotAccessPolicy.admitsUnauthenticated', function () {
  this.timeout(30000);

  const D = 'slot-demo';
  let app: TestApp;
  let domain: TestDomain;

  const get = (path: string) => app.request().get(path).set('Accept', 'application/json');
  const asScraper = (path: string) => get(path).set('x-scrape', 's3cret');

  before(async () => {
    app = await startApp({
      controllers: [SlotRoutes],
      config: {
        'demo.auth': { policies: { read: 'AccessPolicy' }, permissions: { read: 'demo:read' }, domain: D },
        'authz.http.services': [{ name: 'scraper', header: 'X-Scrape', token: 's3cret', authenticated: false }],
        'authz.principals.anonymous.enabled': true,
      },
    });
    // The model permits nothing, so a request that reaches the permission check gets 403.
    domain = await createDomain(D, { permissions: { 'demo:read': {} } });
  });

  after(async () => {
    await domain?.dispose();
    await stopApp();
  });

  it('answers 401 to an unauthenticated principal by default', async () => {
    const res = await asScraper('/slot-demo/plain');

    expect(res).to.have.status(401);
    expect(res.body).to.deep.include({ error: 'unauthenticated', detail: 'this route needs an authenticated principal' });
  });

  it('lets an unauthenticated principal the subclass admits reach the permission check', async () => {
    const res = await asScraper('/slot-demo/admitting');

    expect(res).to.have.status(403);
    expect(res.body).to.deep.include({ error: 'forbidden', permission: 'demo:read' });
  });

  it('keeps the 401 of an anonymous caller the subclass does not admit', async () => {
    const res = await get('/slot-demo/admitting');

    expect(res).to.have.status(401);
    // "an authenticated principal", not "a principal": the request carries the anonymous principal.
    expect(res.body).to.deep.include({ error: 'unauthenticated', detail: 'this route needs an authenticated principal' });
  });
});
