import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { LogLevel, createLogMessageObject, renderTemplate } from '@spinajs/log-common';
import type { ILogEntry } from '@spinajs/log-common';
import { RateLimitFilter } from '@spinajs/log';
import type { IRateLimitFilterOptions } from '@spinajs/log';
import { Bootstrapper, DI } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { CONFIGURATION_CONTAINER_KEY, Configuration } from '@spinajs/configuration';
import { InvalidOption } from '@spinajs/exceptions';
import { Orm, OrmMigrator, OrmMigrationGuard } from '@spinajs/orm';
import { BaseController, Controllers, HttpServer, RealIp, ServerMiddleware, parseTrustProxy } from '@spinajs/http';
import { migrateTestDatabase } from '@spinajs/orm/testing';
import { fsService } from '@spinajs/fs';
import { SqliteOrmDriver } from '@spinajs/orm-sqlite';
import { appEnvOf, sessionCookieName } from '@spinajs/authn-session';
import type { ISessionCookieConfig } from '@spinajs/authn-session';

import * as barrel from '../../src/index.js';
import { CsrfOriginGuard, ownOrigin } from '../../src/middleware/csrf.js';
import { AuthnRealIp } from '../../src/middleware/client-ip.js';
import { CSRF_REFUSAL_LOG_FILTERS, CSRF_REFUSED_EVENT } from '../../src/middleware/csrf-log.js';
import authnHttpConfig from '../../src/config/authn-http.js';
import { AUTHN_PROBE_PATH, authnProbeHits } from './probe.js';
import { TestConfiguration, appOrigin, appPort, req, restoreHttpErrorMap, startHttpServer } from '../token-common.js';
import { fakeContainer } from '@spinajs/testing';
import { mounted } from '../support/server-hooks.js';

const PARTNER = 'https://partner.example.org';
const EVIL = 'https://evil.example.net';

const rendered = (call: sinon.SinonSpyCall): string => renderTemplate(String(call.args[1]), call.args[0] as Record<string, unknown>);

class CsrfConfiguration extends TestConfiguration {}

// Same as releaseHttpServer() of packages/http/test/common.ts, which imports http's sources and so cannot be shared.
async function releaseHttpServer(): Promise<void> {
  await DI.get(HttpServer)?.stop();
  DI.uncache(HttpServer);
  DI.uncache(Controllers);
  for (const type of DI.getRegisteredTypes(BaseController) ?? []) DI.uncache(type as Class<BaseController>);
  DI.uncache(BaseController);
}

/**
 * Middleware instances outlive a suite, so the guard an earlier suite built reads that suite's configuration. Drops the
 * guard and the cached ServerMiddleware list (rebuilt from the other cached instances on the next resolve).
 */
function uncacheGuard(): void {
  // The guard reads the trust AuthnRealIp stored, so the trust settings take effect only with a new AuthnRealIp.
  for (const type of [CsrfOriginGuard, RealIp, AuthnRealIp] as Class<unknown>[]) DI.uncache(type);
  DI.uncache(ServerMiddleware);
}

async function startServer(): Promise<void> {
  uncacheGuard();
  await DI.resolve(Controllers);
  await startHttpServer();
}

/** Restarts the server so the guard reads the given settings when the middleware is built. */
async function restartWith(settings: Record<string, unknown>): Promise<void> {
  await releaseHttpServer();
  const config = DI.get(Configuration)!;
  for (const [path, value] of Object.entries(settings)) config.set(path, value);
  await startServer();
}

const DEFAULTS = { 'authn.http.csrf.enabled': true, 'authn.http.csrf.allowedOrigins': [PARTNER], 'authn.http.trustProxy': null, 'http.trustProxy': null, 'http.csrf.enabled': true, 'http.csrf.allowedOrigins': [], 'http.csrf.exempt': [] };

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

let cookieName: string;

interface Sent {
  status: number;
  body: unknown;
  ran: boolean;
}

async function send(method: Method, headers: Record<string, string>, opts: { cookie?: string | false; path?: string } = {}): Promise<Sent> {
  const path = opts.path ?? AUTHN_PROBE_PATH;
  const r = req();
  let call = method === 'GET' ? r.get(path) : method === 'POST' ? r.post(path) : method === 'PUT' ? r.put(path) : method === 'PATCH' ? r.patch(path) : r.delete(path);
  call = call.set('Accept', 'application/json');
  const cookie = opts.cookie === undefined ? `${cookieName}=not-a-real-session` : opts.cookie;
  if (cookie !== false) call = call.set('Cookie', cookie);
  for (const [name, value] of Object.entries(headers)) call = call.set(name, value);
  const before = authnProbeHits();
  const res = await call;
  return { status: res.status, body: res.body, ran: authnProbeHits() > before };
}

function expectPass(s: Sent): void {
  expect(s.status, JSON.stringify(s.body)).to.eq(200);
  expect(s.ran, 'the handler ran').to.eq(true);
}

function expectRefused(s: Sent): void {
  expect(s.status, JSON.stringify(s.body)).to.eq(403);
  expect(s.body).to.deep.eq({ error: { code: 'E_CSRF_ORIGIN', message: 'Cross-origin request refused' } });
  expect(s.ran, 'the refused request never reached the handler').to.eq(false);
}

// The fake container applies no schema defaults, so the http.csrf ones are listed.
const HTTP_CSRF_DEFAULTS = { 'http.csrf.enabled': true, 'http.csrf.allowedOrigins': [], 'http.csrf.exempt': [], 'http.csrf.ambientCookies': [], 'http.controllers.route.prefix': '' };
const BASE = { ...HTTP_CSRF_DEFAULTS, 'authn.http.csrf.enabled': true, 'authn.http.csrf.allowedOrigins': [], 'authn.session.cookie': { name: 'ssid' }, 'authn.http.trustProxy': null, 'http.trustProxy': null };

function unitGuard(values: Record<string, unknown>): CsrfOriginGuard {
  const mw = new CsrfOriginGuard();
  Object.defineProperty(mw, CONFIGURATION_CONTAINER_KEY, { value: fakeContainer({ ...BASE, ...values }) });
  return mw;
}

function fakeReq(method: string, headers: Record<string, string>, socket: { remoteAddress?: string; encrypted?: boolean } = { remoteAddress: '127.0.0.1' }) {
  return { method, headers, socket, storage: {} } as any;
}

function fakeRes() {
  const res = { statusCode: 200, body: undefined as unknown, status: (c: number) => ((res.statusCode = c), res), json: (b: unknown) => ((res.body = b), res) };
  return res;
}

describe('CsrfOriginGuard (A22, SR-12)', function () {
  this.timeout(60000);

  before(async () => {
    restoreHttpErrorMap();

    DI.unregister(CsrfConfiguration);
    DI.register(CsrfConfiguration).as(Configuration);
    DI.register(SqliteOrmDriver).as('orm-driver-sqlite');

    const bootstrappers = await DI.resolve(Array.ofType(Bootstrapper));
    for (const b of bootstrappers) await b.bootstrap();

    const config = await DI.resolve(Configuration);
    await DI.resolve(fsService);
    await migrateTestDatabase();
    for (const [path, value] of Object.entries(DEFAULTS)) config.set(path, value);
    await startServer();

    cookieName = sessionCookieName(config.get<ISessionCookieConfig>('authn.session.cookie', {}), appEnvOf(config));
  });

  after(async () => {
    await releaseHttpServer();
    DI.unregister(CsrfConfiguration);
    DI.uncache(CsrfConfiguration);
    DI.uncache(Configuration);
    DI.uncache(Orm);
    DI.uncache(OrmMigrator);
    DI.uncache(OrmMigrationGuard);
    uncacheGuard();
  });

  it('the barrel exports the lane CsrfOriginGuard, registered as a ServerMiddleware at Order 4', () => {
    expect(barrel.CsrfOriginGuard).to.eq(CsrfOriginGuard);
    expect(new CsrfOriginGuard().Order).to.eq(4);
    expect(DI.getRegisteredTypes(ServerMiddleware)).to.include(CsrfOriginGuard);
  });

  describe('over the real server', () => {
    beforeEach(async () => restartWith(DEFAULTS));

    it('A22 own origin passes', async () => expectPass(await send('POST', { Origin: appOrigin() })));
    it('SR-12 a cross-origin POST with the session cookie never reaches the handler', async () => expectRefused(await send('POST', { Origin: EVIL })));
    it('A22 a listed origin passes', async () => expectPass(await send('POST', { Origin: PARTNER })));
    it('A22 same-origin fetch metadata passes without Origin', async () => expectPass(await send('POST', { 'Sec-Fetch-Site': 'same-origin' })));

    it('A22 without Origin, same-site, cross-site, none and absent fetch metadata are refused', async () => {
      for (const site of ['same-site', 'cross-site', 'none']) expectRefused(await send('POST', { 'Sec-Fetch-Site': site }));
      expectRefused(await send('POST', {}));
    });

    it('A22 Origin null is refused', async () => expectRefused(await send('POST', { Origin: 'null' })));
    it('A22 another port is another origin', async () => expectRefused(await send('POST', { Origin: `http://127.0.0.1:${appPort() + 1}` })));
    it('A22 a longer host is another origin', async () => expectRefused(await send('POST', { Origin: `http://127.0.0.1.evil.example.net:${appPort()}` })));
    it('A22 a longer listed origin is another origin', async () => expectRefused(await send('POST', { Origin: `${PARTNER}.evil.example.net` })));
    it('A22 another scheme is another origin', async () => expectRefused(await send('POST', { Origin: `https://127.0.0.1:${appPort()}` })));

    it('A22 an origin that only differs in case or adds a path is not the serialized origin', async () => {
      expectRefused(await send('POST', { Origin: 'HTTPS://partner.example.org' }));
      expectRefused(await send('POST', { Origin: `${PARTNER}/` }));
    });

    it('A22 Origin wins over fetch metadata', async () => expectRefused(await send('POST', { Origin: EVIL, 'Sec-Fetch-Site': 'same-origin' })));

    it('A22 every unsafe method is checked: PUT, PATCH, DELETE', async () => {
      for (const method of ['PUT', 'PATCH', 'DELETE'] as const) expectRefused(await send(method, { Origin: EVIL }));
      for (const method of ['PUT', 'PATCH', 'DELETE'] as const) expectPass(await send(method, { Origin: appOrigin() }));
    });

    it('A22 safe methods are not checked', async () => expectPass(await send('GET', { Origin: EVIL })));

    // X1 (default-deny) replaced "requests without the session cookie are exempt": only a non-browser client is.
    it('A22 X1 without the session cookie a browser request is checked, a non-browser client is not', async () => {
      expectRefused(await send('POST', { Origin: EVIL }, { cookie: false }));
      expectRefused(await send('POST', { Origin: EVIL }, { cookie: 'unrelated=1' }));
      expectRefused(await send('POST', { 'Sec-Fetch-Site': 'cross-site' }, { cookie: false }));
      expectPass(await send('POST', { Origin: PARTNER }, { cookie: false }));
      expectPass(await send('POST', {}, { cookie: false }));
      expectPass(await send('POST', {}, { cookie: 'unrelated=1' }));
    });

    it('X1 a cross-site POST to the anonymous routes the old allowlist missed is refused before the controller', async () => {
      const routes = ['auth/register', 'auth/verify', 'auth/passkeys/login', 'auth/passkeys/challenge', 'auth/keys/challenge', 'auth/tokens/revoke', 'auth/login', 'brand-new/anonymous-route'];
      for (const path of routes) {
        expectRefused(await send('POST', { Origin: EVIL }, { cookie: false, path }));
        const own = await send('POST', { Origin: appOrigin() }, { cookie: false, path });
        expect(own.body, path).to.not.deep.eq({ error: { code: 'E_CSRF_ORIGIN', message: 'Cross-origin request refused' } });
      }
    });

    it('X1 http.csrf.* configures the guard next to the deprecated authn.http.csrf.*', async () => {
      const OTHER = 'https://other.example.org';
      await restartWith({ ...DEFAULTS, 'http.csrf.allowedOrigins': [OTHER] });
      expectPass(await send('POST', { Origin: OTHER }));
      expectPass(await send('POST', { Origin: PARTNER }));
      await restartWith({ ...DEFAULTS, 'http.csrf.allowedOrigins': [], 'http.csrf.enabled': false });
      expectPass(await send('POST', { Origin: EVIL }));
      await restartWith({ ...DEFAULTS, 'http.csrf.enabled': true, 'http.csrf.exempt': [`/${AUTHN_PROBE_PATH}`] });
      expectPass(await send('POST', { Origin: EVIL }));
    });

    it('A22 the session cookie is found among other cookies, under either prefix form', async () => {
      const base = cookieName.replace(/^__Host-/, '');
      expectRefused(await send('POST', { Origin: EVIL }, { cookie: `a=1; ${cookieName}=x; b=2` }));
      expectRefused(await send('POST', { Origin: EVIL }, { cookie: `${base}=x` }));
      expectRefused(await send('POST', { Origin: EVIL }, { cookie: `__Host-${base}=x` }));
      expectRefused(await send('POST', { Origin: EVIL }, { cookie: `${cookieName}=` }));
    });

    it('A22 the guard is off when disabled', async () => {
      await restartWith({ ...DEFAULTS, 'authn.http.csrf.enabled': false });
      expectPass(await send('POST', { Origin: EVIL }));
    });

    it('A22 an absent authn.http.csrf.enabled means on', async () => {
      await restartWith({ ...DEFAULTS, 'authn.http.csrf.enabled': undefined, 'authn.http.csrf.allowedOrigins': [] });
      expectRefused(await send('POST', { Origin: EVIL }));
      expectRefused(await send('POST', { Origin: PARTNER }));
      expectPass(await send('POST', { Origin: appOrigin() }));
    });

    it('A22 a cross-origin cookie request to the OIDC link routes is refused (N10)', async () => {
      expectRefused(await send('POST', { Origin: EVIL }, { path: 'auth/oidc/test-provider/link' }));
      expectRefused(await send('DELETE', { Origin: EVIL }, { path: 'auth/oidc/test-provider/link' }));
      expectPass(await send('POST', { Origin: appOrigin() }, { path: 'auth/oidc/test-provider/link' }));
    });

    it('A22 X-Forwarded-Proto and -Host set the own origin only behind a trusted proxy', async () => {
      const forwarded = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'app.example.test' };
      expectRefused(await send('POST', { ...forwarded, Origin: 'https://app.example.test' }));
      expectPass(await send('POST', { ...forwarded, Origin: appOrigin() }));

      await restartWith({ ...DEFAULTS, 'authn.http.trustProxy': ['loopback'] });
      expectPass(await send('POST', { ...forwarded, Origin: 'https://app.example.test' }));
      expectRefused(await send('POST', { ...forwarded, Origin: appOrigin() }));

      await restartWith({ ...DEFAULTS, 'http.trustProxy': ['loopback'] });
      expectPass(await send('POST', { ...forwarded, Origin: 'https://app.example.test' }));

      await restartWith({ ...DEFAULTS, 'authn.http.trustProxy': 0, 'http.trustProxy': ['loopback'] });
      expectRefused(await send('POST', { ...forwarded, Origin: 'https://app.example.test' }));
    });
  });

  describe('ownOrigin', () => {
    const none = parseTrustProxy(null, 'k');
    const proxied = parseTrustProxy(['10.0.0.0/8'], 'k');
    const forwarded = { host: 'internal:3000', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'App.Example.Test' };

    it('takes the scheme from the connection and the host from Host without a trusted proxy', () => {
      expect(ownOrigin(fakeReq('POST', forwarded, { remoteAddress: '10.0.0.5' }), none)).to.eq('http://internal:3000');
      expect(ownOrigin(fakeReq('POST', forwarded, { remoteAddress: '203.0.113.9' }), proxied)).to.eq('http://internal:3000');
      expect(ownOrigin(fakeReq('POST', { host: 'app.example.test' }, { remoteAddress: '203.0.113.9', encrypted: true }), none)).to.eq('https://app.example.test');
    });

    it('takes X-Forwarded-Proto and -Host from a trusted proxy', () => {
      expect(ownOrigin(fakeReq('POST', forwarded, { remoteAddress: '10.0.0.5' }), proxied)).to.eq('https://app.example.test');
      expect(ownOrigin(fakeReq('POST', forwarded, { remoteAddress: '::ffff:10.0.0.5' }), proxied)).to.eq('https://app.example.test');
    });

    it('normalises the default port', () => {
      expect(ownOrigin(fakeReq('POST', { host: 'app.example.test:80' }), none)).to.eq('http://app.example.test');
    });

    it('has no own origin without a usable Host', () => {
      for (const host of [undefined, '', 'app.example.test/x', 'evil.example@app.example.test', 'a b']) {
        const headers: Record<string, string> = host === undefined ? {} : { host };
        expect(ownOrigin(fakeReq('POST', headers), none), String(host)).to.eq(undefined);
      }
    });
  });

  describe('built from configuration', () => {
    const run = (guard: CsrfOriginGuard, method: string, headers: Record<string, string>) => {
      const handler = mounted(guard)!;
      const res = fakeRes();
      const next = sinon.spy();
      handler(fakeReq(method, { cookie: 'ssid=x; __Host-ssid=x', ...headers }), res, next);
      return { passed: next.calledOnce, status: res.statusCode };
    };

    it('treats every method but GET, HEAD and OPTIONS as unsafe', () => {
      const guard = unitGuard({});
      for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(run(guard, method, { origin: EVIL }).passed, method).to.eq(true);
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'PROPFIND', 'get']) expect(run(guard, method, { origin: EVIL }), method).to.deep.eq({ passed: false, status: 403 });
    });

    it('without a usable Host only listed origins pass', () => {
      const guard = unitGuard({ 'authn.http.csrf.allowedOrigins': [PARTNER] });
      expect(run(guard, 'POST', { origin: PARTNER }).passed).to.eq(true);
      expect(run(guard, 'POST', { origin: 'http://' }).passed).to.eq(false);
      expect(run(guard, 'POST', { origin: 'http://localhost', host: 'localhost' }).passed).to.eq(true);
    });

    it('listed origins are normalised when the guard is built', () => {
      const guard = unitGuard({ 'authn.http.csrf.allowedOrigins': ['HTTPS://Partner.Example.Org:443/'] });
      expect(run(guard, 'POST', { origin: PARTNER }).passed).to.eq(true);
    });

    it('an allowed origin the schema pattern cannot judge fails when the middleware is built, naming the key', () => {
      expect(() => unitGuard({ 'authn.http.csrf.allowedOrigins': ['https://partner.example.org:99999'] }).isEnabled()).to.throw(InvalidOption, 'authn.http.csrf.allowedOrigins');
    });

    it('takes the own origin through the trust RealIp stored for the request, never parsing a setting itself', () => {
      const guard = unitGuard({ 'authn.http.trustProxy': 'nope' });
      expect(guard.isEnabled()).to.eq(true);
      const handler = mounted(guard)!;
      const forwarded = { cookie: 'ssid=x', host: 'internal:3000', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'app.example.test', origin: 'https://app.example.test' };
      const viaProxy = { ...fakeReq('POST', forwarded), storage: { proxyTrust: parseTrustProxy(1, 'k') } };
      const next = sinon.spy();
      handler(viaProxy, fakeRes(), next);
      expect(next.calledOnce, 'trusted proxy: the forwarded origin is the own one').to.eq(true);
      const direct = sinon.spy();
      handler(fakeReq('POST', forwarded), fakeRes(), direct);
      expect(direct.called, 'no stored trust: the forwarded headers do not count').to.eq(false);
    });

    it('is off only for enabled: false', () => {
      expect(mounted(unitGuard({ 'authn.http.csrf.enabled': false }))).to.eq(null);
      expect(mounted(unitGuard({ 'authn.http.csrf.enabled': true }))).to.be.a('function');
      expect(mounted(unitGuard({ 'authn.http.csrf.enabled': null })), 'null').to.be.a('function');
      expect(mounted(unitGuard({ 'authn.http.csrf.enabled': undefined })), 'undefined').to.be.a('function');
    });

    it('a cookie block without a name still watches ssid', () => {
      const guard = unitGuard({ 'authn.session.cookie': {} });
      expect(run(guard, 'POST', { origin: EVIL, cookie: 'ssid=x' }), 'ssid').to.deep.eq({ passed: false, status: 403 });
    });

    it('checks the configured cookie name, bare and with __Host-', () => {
      const sid = unitGuard({ 'authn.session.cookie': { name: 'sid' } });
      for (const cookie of ['sid=x', '__Host-sid=x']) expect(run(sid, 'POST', { origin: EVIL, cookie }).passed, cookie).to.eq(false);
      expect(run(sid, 'POST', { cookie: 'ssid=x; __Host-ssid=x' }).passed).to.eq(true);

      const prefixed = unitGuard({ 'authn.session.cookie': { name: '__Host-sid' } });
      for (const cookie of ['__Host-sid=x', '__Host-__Host-sid=x']) expect(run(prefixed, 'POST', { origin: EVIL, cookie }).passed, cookie).to.eq(false);
    });

    it('logs each refusal with its event, naming both origins and the settings, never the cookie', () => {
      const guard = unitGuard({});
      const warn = sinon.spy();
      Object.defineProperty(guard, 'Log', { value: { warn } });
      const handler = mounted(guard)!;
      const hit = (headers: Record<string, string>) => handler(fakeReq('POST', { cookie: 'ssid=secret-cookie-value', host: 'app_upstream:1337', ...headers }), fakeRes(), sinon.spy());
      hit({ origin: 'https://app.example.com' });
      hit({ origin: 'https://app.example.com' });
      expect(warn.callCount).to.eq(2);
      expect(warn.firstCall.args[0]).to.include({ event: CSRF_REFUSED_EVENT });
      const line = rendered(warn.firstCall);
      expect(line).to.contain('https://app.example.com').and.contain('http://app_upstream:1337').and.contain('trustProxy').and.contain('allowedOrigins');
      expect(line).to.not.contain('secret-cookie-value');
      hit({ origin: 'not an origin\nforged log line' });
      hit({ 'sec-fetch-site': 'cross-site' });
      expect(rendered(warn.getCall(2))).to.contain('Origin malformed').and.not.contain('forged');
      expect(rendered(warn.getCall(3))).to.contain('Sec-Fetch-Site cross-site');
      hit({ origin: 'http://app_upstream:1337' });
      expect(warn.callCount, 'a passing request logs nothing').to.eq(4);
    });

    describe('through the logger filters the package config ships', () => {
      /** A Log whose warn runs the entry through CSRF_REFUSAL_LOG_FILTERS as FrameworkLogger.write() would. */
      function filteredLog(now: () => number) {
        const filters = CSRF_REFUSAL_LOG_FILTERS.map((spec) => new RateLimitFilter(spec as IRateLimitFilterOptions, now));
        const lines: string[] = [];
        const warn = (fields: Record<string, unknown>, template: string) => {
          let entry: ILogEntry | null = createLogMessageObject(null as never, renderTemplate(template, fields), LogLevel.Warn, 'authn-http', { ...fields });
          for (const f of filters) entry = entry && f.apply(entry);
          if (entry) lines.push(String(entry.Variables.message));
        };
        return { log: { warn }, lines };
      }

      function filteredGuard(now: () => number) {
        const guard = unitGuard({});
        const { log, lines } = filteredLog(now);
        Object.defineProperty(guard, 'Log', { value: log });
        const handler = mounted(guard)!;
        const hit = (origin: string) => handler(fakeReq('POST', { cookie: 'ssid=x', host: 'app_upstream:1337', origin }), fakeRes(), sinon.spy());
        return { hit, lines };
      }

      it('are in the package config', () => {
        expect(authnHttpConfig.logger.filters).to.deep.eq(CSRF_REFUSAL_LOG_FILTERS);
      });

      it('keep one line per origin pair a minute; the next one says how many were suppressed', () => {
        let clock = 0;
        const { hit, lines } = filteredGuard(() => clock);
        hit('https://app.example.com');
        hit('https://app.example.com');
        hit('https://app.example.com');
        hit('https://other.example.com');
        expect(lines).to.have.length(2);
        expect(lines[0]).to.not.contain('suppressed');
        clock = 60_000;
        hit('https://app.example.com');
        expect(lines).to.have.length(3);
        expect(lines[2]).to.contain('(2 suppressed)');
      });

      it('keep at most 20 lines a minute however the origins vary, and long values are clipped', () => {
        const { hit, lines } = filteredGuard(() => 0);
        for (let i = 0; i < 100; i++) hit(`https://e${i}.${'a'.repeat(200)}.example`);
        expect(lines).to.have.length(20);
        expect(lines[0].length).to.be.below(500);
      });
    });
  });
});
