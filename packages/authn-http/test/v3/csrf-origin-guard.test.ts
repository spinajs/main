import 'mocha';
import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { readdirSync } from 'node:fs';
import { MemoryTarget } from '@spinajs/log';
import type { IContainer } from '@spinajs/di';
import { InvalidOption } from '@spinajs/exceptions';
import { CONTROLLED_DESCRIPTOR_SYMBOL, CSRF_REFUSED_BODY, HTTP_CONFIGURATION_SCHEMA, isCsrfExempt, parseTrustProxy } from '@spinajs/http';
import type { IControllerDescriptor } from '@spinajs/http';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AUTHN_SESSION_CONFIGURATION_SCHEMA } from '@spinajs/authn-session';
import { FakeClock } from '@spinajs/authn-testing';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import type { TestAppOptions } from '@spinajs/testing';

import { AUTHN_HTTP_CONFIGURATION_SCHEMA, CsrfOriginGuard } from '../../src/index.js';
import { CSRF_REFUSAL_LOG_FILTERS, CSRF_REFUSED_EVENT } from '../../src/middleware/csrf-log.js';
import shipped from '../../src/config/authn-http.js';
import { mounted } from '../support/server-hooks.js';

chai.use(chaiAsPromised);

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_HTTP_CONFIGURATION_SCHEMA, AUTHN_SESSION_CONFIGURATION_SCHEMA, HTTP_CONFIGURATION_SCHEMA];
const HOST = 'app_upstream:1337';
const OWN = `http://${HOST}`;
const PARTNER = 'https://partner.example.org';
const OTHER = 'https://other.example.org';
const EVIL = 'https://evil.example.net';

interface Settings {
  http?: Record<string, unknown>;
  csrf?: Record<string, unknown>;
  cookie?: Record<string, unknown>;
  env?: string;
}

const LOGGER = { targets: [{ name: 'Memory', type: 'MemoryTarget' }], rules: [{ name: '*', level: 'warn', target: 'Memory' }], filters: shipped.logger.filters };

async function appWith({ http = {}, csrf = {}, cookie = {}, env }: Settings = {}, scope: TestAppOptions['scope'] = 'child'): Promise<IContainer> {
  const { container } = await createTestApp({ scope, bootstrap: false, schemas: SCHEMAS, env, config: { logger: LOGGER, http: { csrf: http }, authn: { http: { csrf }, session: { cookie } } } });
  return container;
}

/** The guard as an app resolves it, which runs its boot check. */
const guardWith = async (settings?: Settings): Promise<CsrfOriginGuard> => (await appWith(settings)).resolve(CsrfOriginGuard);

/** An app whose log is read: loggers take their targets from the root container. */
const loggingApp = (settings?: Settings) => appWith(settings, 'root');
const logged = (app: IContainer) => (app.get(MemoryTarget)?.getRecords() ?? []).map((r) => r.Variables);
const lines = (app: IContainer): string[] => logged(app).map((v) => String(v.message));

/** POSTs through the guard as HttpServer mounts it: 200 when it lets the request through. */
function sender(guard: CsrfOriginGuard): (headers: Record<string, string>, storage?: Record<string, unknown>) => number {
  const handler = mounted(guard)!;
  return (headers, storage = {}) => {
    let status = 0;
    const res = { status: (code: number) => ((status = code), res), json: (body: unknown) => (expect(body).to.deep.eq(CSRF_REFUSED_BODY), res) };
    handler({ method: 'POST', path: '/x', headers: { host: HOST, ...headers }, socket: { remoteAddress: '127.0.0.1' }, storage }, res, () => (status = 200));
    return status;
  };
}

// The origin rules themselves are tested in @spinajs/http (csrf, same-origin) and over HTTP by the behaviour rule A22.
describe('CsrfOriginGuard: what authn adds to the CsrfGuard of @spinajs/http', function () {
  this.timeout(20000);
  afterEach(disposeTestApps);

  it('no route of this package is @CsrfExempt()', async () => {
    // The directory the package config gives to the controller scan, so a new controller is checked too.
    const dir = new URL('../../src/v3/controllers/', import.meta.url);
    const routes: string[] = [];
    const exempt: string[] = [];
    for (const file of readdirSync(dir)) {
      const exported = Object.values((await import(new URL(file, dir).href)) as Record<string, unknown>);
      for (const controller of exported.filter((e) => typeof e === 'function')) {
        const prototype = controller.prototype as object;
        const descriptor = Reflect.getMetadata(CONTROLLED_DESCRIPTOR_SYMBOL, prototype) as IControllerDescriptor | undefined;
        for (const method of descriptor?.Routes.keys() ?? []) {
          routes.push(`${controller.name}.${String(method)}`);
          if (isCsrfExempt(prototype, method)) exempt.push(routes.at(-1)!);
        }
      }
    }
    expect(routes).to.include.members(['AuthnLoginController.login', 'AuthnSessionsController.revokeOthers']);
    expect(exempt).to.deep.eq([]);
  });

  describe('the session cookie is an ambient cookie', () => {
    it('bare, with __Host-, empty and among other cookies; another cookie is not', async () => {
      const send = sender(await guardWith());
      for (const cookie of ['ssid=x', '__Host-ssid=x', 'ssid=', 'a=1; ssid=x; b=2']) {
        expect(send({ cookie }), cookie).to.eq(403);
        expect(send({ cookie, origin: OWN }), cookie).to.eq(200);
      }
      expect(send({ cookie: 'theme=dark' })).to.eq(200);
    });

    it('under the name of authn.session.cookie, next to those of http.csrf.ambientCookies', async () => {
      const send = sender(await guardWith({ cookie: { name: 'sid' }, http: { ambientCookies: ['app_sid'] } }));
      for (const cookie of ['sid=x', '__Host-sid=x', 'app_sid=x']) expect(send({ cookie }), cookie).to.eq(403);
      expect(send({ cookie: 'ssid=x; __Host-ssid=x' })).to.eq(200);

      const prefixed = sender(await guardWith({ cookie: { name: '__Host-sid' } }));
      for (const cookie of ['__Host-sid=x', '__Host-__Host-sid=x']) expect(prefixed({ cookie }), cookie).to.eq(403);
    });
  });

  it('the own origin comes from X-Forwarded-Proto and -Host only with the trust stored for the request', async () => {
    const send = sender(await guardWith());
    const forwarded = { cookie: 'ssid=x', origin: 'https://app.example.test', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'app.example.test' };
    expect(send(forwarded)).to.eq(403);
    expect(send(forwarded, { proxyTrust: parseTrustProxy(1, 'k') })).to.eq(200);
  });

  describe('SameSite=None fails the boot without the guard and an allowed origin', () => {
    const none = { sameSite: 'None' };

    for (const env of ['production', 'qa-eu-1']) {
      it(`${env}: names the keys`, async () => {
        await expect(guardWith({ env, cookie: none })).to.be.rejectedWith(InvalidOption, /authn\.session\.cookie\.sameSite.*http\.csrf\.allowedOrigins/);
        await expect(guardWith({ env, cookie: none, http: { enabled: false, allowedOrigins: [PARTNER] } })).to.be.rejectedWith(InvalidOption);
        await expect(guardWith({ env, cookie: none, http: { allowedOrigins: [PARTNER] }, csrf: { enabled: false } })).to.be.rejectedWith(InvalidOption);
      });

      it(`${env}: boots with an allowed origin from either key, and with any other SameSite`, async () => {
        await guardWith({ env, cookie: none, http: { allowedOrigins: [PARTNER] } });
        await guardWith({ env, cookie: none, csrf: { allowedOrigins: [PARTNER] } });
        for (const sameSite of ['Strict', 'Lax']) await guardWith({ env, cookie: { sameSite }, http: { enabled: false } });
      });
    }

    it('development and test boot whatever the setting', async () => {
      for (const env of ['development', 'test']) for (const enabled of [true, false]) await guardWith({ env, cookie: none, http: { enabled } });
    });
  });

  describe('the deprecated authn.http.csrf.*', () => {
    it('allowedOrigins counts next to http.csrf.allowedOrigins', async () => {
      const send = sender(await guardWith({ http: { allowedOrigins: [OTHER] }, csrf: { allowedOrigins: ['HTTPS://Partner.Example.Org:443/'] } }));
      expect([OTHER, PARTNER, EVIL].map((origin) => send({ origin }))).to.deep.eq([200, 200, 403]);
    });

    it('an allowed origin the schema pattern cannot judge fails the boot, naming the key', async () => {
      await expect(guardWith({ csrf: { allowedOrigins: [`${PARTNER}:99999`] } })).to.be.rejectedWith(InvalidOption, 'authn.http.csrf.allowedOrigins');
    });

    it('enabled: false in either switches the guard off', async () => {
      expect((await guardWith()).isEnabled()).to.eq(true);
      expect((await guardWith({ csrf: { enabled: false } })).isEnabled()).to.eq(false);
      expect((await guardWith({ http: { enabled: false } })).isEnabled()).to.eq(false);
    });

    it('unauthenticatedRoutes is ignored', async () => {
      expect(sender(await guardWith({ csrf: { unauthenticatedRoutes: ['/custom/signin'] } }))({ origin: EVIL })).to.eq(403);
    });

    it('each key in use is named in one warning; the package config ships none', async () => {
      const app = await loggingApp({ csrf: { enabled: false, allowedOrigins: [PARTNER], unauthenticatedRoutes: [] } });
      (await app.resolve(CsrfOriginGuard)).isEnabled();
      expect(logged(app).map((v) => v.keys)).to.deep.eq(['authn.http.csrf.enabled, authn.http.csrf.allowedOrigins, authn.http.csrf.unauthenticatedRoutes']);
      expect(shipped).to.not.have.nested.property('authn.http.csrf');
    });
  });

  describe('the line a refusal logs', () => {
    it('names its event, both origins and the settings, never the cookie nor a malformed origin; a passing request logs nothing', async () => {
      const app = await loggingApp();
      const send = sender(await app.resolve(CsrfOriginGuard));
      const cookie = 'ssid=secret-cookie-value';
      send({ cookie, origin: 'https://app.example.com' });
      send({ cookie, origin: 'not an origin\nforged log line' });
      send({ cookie, 'sec-fetch-site': 'cross-site' });
      send({ cookie, origin: OWN });

      expect(logged(app).map((v) => v.event)).to.deep.eq([CSRF_REFUSED_EVENT, CSRF_REFUSED_EVENT, CSRF_REFUSED_EVENT]);
      const [foreign, malformed, fetched] = lines(app);
      expect(foreign).to.contain('https://app.example.com').and.contain(OWN).and.contain('trustProxy').and.contain('allowedOrigins');
      expect(malformed).to.contain('Origin malformed').and.not.contain('forged');
      expect(fetched).to.contain('Sec-Fetch-Site cross-site');
      expect(JSON.stringify(logged(app))).to.not.contain('secret-cookie-value');
    });

    describe('through the logger filters the package config ships', () => {
      const clock = new FakeClock();
      beforeEach(() => clock.install());
      afterEach(() => clock.uninstall());

      it('are in the package config', () => {
        expect(shipped.logger.filters).to.deep.eq(CSRF_REFUSAL_LOG_FILTERS);
      });

      it('keep one line per origin pair a minute; the next one says how many were suppressed', async () => {
        const app = await loggingApp();
        const send = sender(await app.resolve(CsrfOriginGuard));
        for (const origin of [PARTNER, PARTNER, PARTNER, OTHER]) send({ origin });
        expect(lines(app)).to.have.length(2);
        expect(lines(app)[0]).to.not.contain('suppressed');
        clock.tick(60_000);
        send({ origin: PARTNER });
        expect(lines(app)).to.have.length(3);
        expect(lines(app)[2]).to.contain('(2 suppressed)');
      });

      it('keep at most 20 lines a minute however the origins vary, and long values are clipped', async () => {
        const app = await loggingApp();
        const send = sender(await app.resolve(CsrfOriginGuard));
        for (let i = 0; i < 100; i++) send({ origin: `https://e${i}.${'a'.repeat(200)}.example` });
        expect(lines(app)).to.have.length(20);
        expect(lines(app)[0].length).to.be.below(500);
      });
    });
  });
});
