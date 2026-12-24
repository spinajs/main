import 'mocha';
import { expect } from 'chai';
import { InvalidOption } from '@spinajs/exceptions';
import { Log } from '@spinajs/log';
import { HTTP_CONFIGURATION_SCHEMA } from '@spinajs/http';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { AUTHN_SESSION_CONFIGURATION_SCHEMA, PUBLIC_DEFAULT_COOKIE_SECRET } from '@spinajs/authn-session';

import { AUTHN_HTTP_CONFIGURATION_SCHEMA, AUTHN_HTTP_RATE_LIMITS, AUTHN_HTTP_SESSION_RATE_LIMITS, AuthnRealIp, ClientIp, CsrfOriginGuard, AuthnMiddleware, ApiKeyHeaderExtractor, AuthorizationBearerExtractor, proxyTrustOf } from '../../src/index.js';
import { registeredSchemasAfter } from '../support/registered-schemas.js';
import { AuthnHttpConfigBootstrapper } from '../../src/bootstrap.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';
import { bindConfigurationContainer } from '@spinajs/configuration';
import { mounted } from '../support/server-hooks.js';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_HTTP_CONFIGURATION_SCHEMA, AUTHN_SESSION_CONFIGURATION_SCHEMA, HTTP_CONFIGURATION_SCHEMA];
const STRONG = 'unit-' + 'Zx8q'.repeat(10);
const bad = (values: Record<string, unknown>) => configurationViolations({ schemas: SCHEMAS, config: values });

const reqFrom = (peer: string, headers: Record<string, string> = {}, method = 'GET') => ({ method, headers, socket: { remoteAddress: peer }, storage: {} as Record<string, unknown> }) as never;

function run(handler: (req: never, res: never, next: () => void) => void, req: never): { passed: boolean; status?: number } {
  let passed = false;
  const res = {
    statusCode: 0,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  };
  handler(req, res as never, () => {
    passed = true;
  });
  return { passed, status: res.statusCode || undefined };
}

describe('authn http middlewares through @Config and the schemas', () => {
  afterEach(disposeTestApps);

  describe('schema', function () {
    this.timeout(20000);

    // The update interval moved with the last-use stamp to authn-token's TokenStrategy.
    it('gives the api-key and bearer extractors the token header and prefix they read', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      const apiKey = bindConfigurationContainer(new ApiKeyHeaderExtractor(), child) as unknown as Record<string, unknown>;
      const bearer = bindConfigurationContainer(new AuthorizationBearerExtractor(), child) as unknown as Record<string, unknown>;
      expect([apiKey.HeaderName, apiKey.Prefix, bearer.Prefix]).to.deep.equal(['x-api-key', 'spt_', 'spt_']);
    });

    it('AuthnHttpConfigBootstrapper registers the authn.http fragment', () => {
      expect(AUTHN_HTTP_CONFIGURATION_SCHEMA.$configurationModule).to.eq('authn.http');
      expect(registeredSchemasAfter(() => new AuthnHttpConfigBootstrapper().bootstrap())).to.include(AUTHN_HTTP_CONFIGURATION_SCHEMA);
    });

    it('with no user config, the effective authn.http equals the defaults of the former single authn schema', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('authn.http')).to.deep.eq({
        csrf: { enabled: true, allowedOrigins: [] },
        registration: { notifyExisting: true },
        hooks: { request: false },
        admin: { basePath: 'authn/admin/users' },
        rateLimit: { ...AUTHN_HTTP_RATE_LIMITS, ...AUTHN_HTTP_SESSION_RATE_LIMITS },
        logout: { clearSiteData: ['cache', 'cookies', 'storage'] },
      });
    });

    it('fills the csrf and session cookie defaults', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('authn.http.csrf')).to.deep.eq({ enabled: true, allowedOrigins: [] });
      expect(configuration.get('authn.session.cookie')).to.deep.include({ name: 'ssid', hostPrefix: 'auto', secure: 'auto', sameSite: 'strict' });
    });

    it('names the bad csrf, trust and secret key', async () => {
      expect(await bad({ authn: { http: { csrf: { enabled: null } } } })).to.include('authn.http.csrf.enabled');
      expect(await bad({ authn: { http: { csrf: { enabled: 'false' } } } })).to.include('authn.http.csrf.enabled');
      expect(await bad({ authn: { http: { csrf: { allowedOrigins: ['https://ok.example.org', 'partner.example.org'] } } } })).to.include('authn.http.csrf.allowedOrigins.1');
      expect(await bad({ authn: { http: { csrf: { allowedOrigins: 'https://ok.example.org' } } } })).to.include('authn.http.csrf.allowedOrigins');
      expect(await bad({ authn: { http: { trustProxy: -1 } } })).to.include('authn.http.trustProxy');
      for (const entry of ['nope', '10.0.0.0/33', '10.0.0', '10.0.0.1,10.0.0.2', 'fc00::/129', 'fe80::1%eth0']) {
        expect(await bad({ authn: { http: { trustProxy: [entry] } } }), entry).to.include('authn.http.trustProxy.0');
      }
      expect(await bad({ authn: { http: { trustProxy: ['loopback', 'linklocal', 'uniquelocal', '10.0.0.1', ' 10.0.0.0/8 ', '::1', 'fc00::/7', '::ffff:10.0.0.0/8'] } } })).to.deep.eq([]);
      expect(await bad({ http: { cookie: { secret: '' } } })).to.include('http.cookie.secret');
    });

    it('accepts csrf off', async () => {
      expect(await bad({ authn: { http: { csrf: { enabled: false } } } })).to.deep.eq([]);
    });

    it('takes the logout Clear-Site-Data directives, defaults them to cache, cookies and storage, and names an unknown one', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { http: { logout: {} } } } });
      expect(configuration.get('authn.http.logout.clearSiteData')).to.deep.eq(['cache', 'cookies', 'storage']);
      for (const list of [[], ['cache', 'cookies'], ['executionContexts'], ['*']]) {
        expect(await bad({ authn: { http: { logout: { clearSiteData: list } } } }), JSON.stringify(list)).to.deep.eq([]);
      }
      expect(await bad({ authn: { http: { logout: { clearSiteData: ['cache', 'everything'] } } } })).to.include('authn.http.logout.clearSiteData.1');
      expect(await bad({ authn: { http: { logout: { clearSiteData: ['cache', 'cache'] } } } })).to.include('authn.http.logout.clearSiteData');
      expect(await bad({ authn: { http: { logout: { clearSiteData: 'cache' } } } })).to.include('authn.http.logout.clearSiteData');
    });
  });

  describe('proxyTrustOf', () => {
    it('takes authn.http.trustProxy, else http.trustProxy when the former is null or absent', () => {
      expect(proxyTrustOf(2, 5)).to.deep.eq({ hops: 2 });
      expect(proxyTrustOf(null, 3)).to.deep.eq({ hops: 3 });
      expect(proxyTrustOf(undefined, undefined)).to.deep.eq({ hops: 0 });
      expect(proxyTrustOf(0, 3)).to.deep.eq({ hops: 0 });
    });

    it('names the key whose setting does not compile', () => {
      expect(() => proxyTrustOf(['10.0.0.0/33'], null)).to.throw(InvalidOption, 'authn.http.trustProxy');
      expect(() => proxyTrustOf(null, ['nope'])).to.throw(InvalidOption, 'http.trustProxy');
    });
  });

  describe('AuthnRealIp and ClientIp', () => {
    /** AuthnRealIp then ClientIp on one request, as the server mounts them. */
    const chain = async (config: Record<string, unknown>) => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config });
      const realIp = mounted(bindConfigurationContainer(new AuthnRealIp(), child))!;
      const clientIp = mounted(bindConfigurationContainer(new ClientIp(), child))!;
      return (req: never) => {
        realIp(req, {}, () => undefined);
        clientIp(req, {}, () => undefined);
        return (req as { storage: { ClientIp?: string; realIp?: string } }).storage;
      };
    };

    it("takes the client behind the trusted proxies of its container's configuration", async () => {
      const storage = (await chain({ authn: { http: { trustProxy: ['10.0.0.0/8'] } } }))(reqFrom('10.0.0.5', { 'x-forwarded-for': '203.0.113.7' }));
      expect([storage.realIp, storage.ClientIp]).to.deep.eq(['203.0.113.7', '203.0.113.7']);
    });

    it('falls back to http.trustProxy and reads the socket address with neither', async () => {
      expect((await chain({ http: { trustProxy: 1 } }))(reqFrom('10.0.0.5', { 'x-forwarded-for': '203.0.113.7' })).ClientIp).to.eq('203.0.113.7');
      expect((await chain({}))(reqFrom('10.0.0.5', { 'x-forwarded-for': '203.0.113.7' })).ClientIp).to.eq('10.0.0.5');
    });

    it('still refuses an address the schema cannot judge when the middleware is built', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { http: { trustProxy: ['fe80:::1'] } } } });
      const err = await bindConfigurationContainer(new AuthnRealIp(), child).resolve().then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err).to.be.instanceOf(InvalidOption).with.property('message').that.contains('authn.http.trustProxy');
    });
  });

  describe('CsrfOriginGuard', () => {
    const cookieHeaders = (origin: string) => ({ cookie: 'ssid=x', origin, host: 'app.example.org' });
    const guardOf = (child: Parameters<typeof bindConfigurationContainer>[1]) => {
      const guard = bindConfigurationContainer(new CsrfOriginGuard(), child);
      Object.defineProperty(guard, 'Log', { value: { warn: () => undefined } });
      return guard;
    };

    it('refuses a cross-origin unsafe request carrying the session cookie, passes a listed and the own origin', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { http: { csrf: { allowedOrigins: ['HTTPS://Partner.Example.Org:443/'] } } } } });
      const handler = mounted(guardOf(child))!;
      expect(run(handler, reqFrom('10.0.0.5', cookieHeaders('https://evil.example.org'), 'POST')), 'foreign').to.deep.eq({ passed: false, status: 403 });
      expect(run(handler, reqFrom('10.0.0.5', cookieHeaders('https://partner.example.org'), 'POST')).passed, 'listed, normalised').to.eq(true);
      expect(run(handler, reqFrom('10.0.0.5', cookieHeaders('http://app.example.org'), 'POST')).passed, 'own').to.eq(true);
    });

    it('is off only for enabled: false, and takes the session cookie name from authn.session.cookie', async () => {
      expect(mounted(guardOf((await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { http: { csrf: { enabled: false } } } } })).container))).to.eq(null);
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { session: { cookie: { name: 'sid2' } } } } });
      const handler = mounted(guardOf(child))!;
      expect(run(handler, reqFrom('10.0.0.5', { cookie: 'ssid=x', host: 'app.example.org' }, 'POST')).passed, 'another cookie').to.eq(true);
      expect(run(handler, reqFrom('10.0.0.5', { cookie: 'sid2=x', origin: 'https://evil.example.org', host: 'app.example.org' }, 'POST')).passed).to.eq(false);
    });

    it('still refuses an allowed origin the pattern cannot judge, naming the key', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { http: { csrf: { allowedOrigins: ['https://partner.example.org:99999'] } } } } });
      expect(() => guardOf(child).isEnabled()).to.throw(InvalidOption, 'authn.http.csrf.allowedOrigins');
    });
  });

  describe('AuthnMiddleware boot', () => {
    const middleware = async (values: Record<string, unknown>, env: string) => {
      const { container: child, config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: values, env: env });
      const mw = bindConfigurationContainer(new AuthnMiddleware(), child) as unknown as Record<string, unknown>;
      const warnings: string[] = [];
      Object.defineProperty(mw, 'Configuration', { value: configuration });
      Object.defineProperty(mw, 'Log', { value: { warn: (m: string) => warnings.push(m) } as unknown as Log });
      Object.assign(mw, { Container: {}, Sessions: { restore: async () => null }, Extractors: [], Resolvers: [] });
      return { mw: mw as unknown as AuthnMiddleware, warnings };
    };

    it('refuses the public default secret outside development and test, and a missing secret anywhere', async () => {
      await middleware({ http: { cookie: { secret: STRONG } } }, 'production').then(({ mw }) => mw.resolve());
      let error: unknown;
      try {
        await (await middleware({ http: { cookie: { secret: PUBLIC_DEFAULT_COOKIE_SECRET } } }, 'production')).mw.resolve();
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.contain('public default');
      error = undefined;
      try {
        await (await middleware({}, 'test')).mw.resolve();
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.contain('http.cookie.secret is not set');
    });

    it('warns about the public secret in test and about a missing publicOrigin', async () => {
      const { mw, warnings } = await middleware({ http: { cookie: { secret: PUBLIC_DEFAULT_COOKIE_SECRET } } }, 'test');
      await mw.resolve();
      expect(warnings.join('\n')).to.contain('public default').and.to.contain('authn.http.publicOrigin is not set');
      const set = await middleware({ http: { cookie: { secret: STRONG } }, authn: { http: { publicOrigin: 'https://app.example.org' } } }, 'test');
      await set.mw.resolve();
      expect(set.warnings).to.deep.eq([]);
    });

    it('takes the cookie name from authn.session.cookie and the env flags from the app env', async () => {
      const prod = await middleware({ http: { cookie: { secret: STRONG } } }, 'production');
      await prod.mw.resolve();
      expect((prod.mw as unknown as { CookieName: string }).CookieName).to.eq('__Host-ssid');
      const dev = await middleware({ http: { cookie: { secret: STRONG } }, authn: { session: { cookie: { name: 'sid2' } } } }, 'test');
      await dev.mw.resolve();
      expect((dev.mw as unknown as { CookieName: string }).CookieName).to.eq('sid2');
    });
  });
});
