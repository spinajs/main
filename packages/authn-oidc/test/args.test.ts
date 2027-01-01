import 'mocha';
import { expect } from 'chai';
import { InvalidArgument } from '@spinajs/exceptions';
import { parseTrustProxy } from '@spinajs/http';
import type { IRoute, IRouteParameter, Request, RouteArgs } from '@spinajs/http';
import { disposeTestApps } from '@spinajs/testing';
import { ValidationFailed } from '@spinajs/validation';

import { OidcLogoutFormArg, OidcRequestArg } from '../src/args.js';
import type { FlowRequestOptions } from '../src/args.js';
import { BackchannelForm } from '../src/dto.js';
import type { OidcRequest } from '../src/login.js';
import { OidcProviders } from '../src/providers.js';
import { oidcApp } from './support/oidc-app.js';
import { recordingLog } from './support/recording-log.js';

const FORM = 'application/x-www-form-urlencoded';
const PROXY = '10.0.0.5';

interface Sent {
  readonly headers?: Record<string, string>;
  readonly body?: object;
  readonly trust?: unknown;
}

const requestOf = (s: Sent): Request =>
  ({
    is: (type: string) => s.headers?.['content-type']?.split(';')[0] === type && type,
    headers: { host: 'app.example.test', ...s.headers },
    socket: { encrypted: false, remoteAddress: PROXY },
    storage: { ClientIp: '192.0.2.1', ...(s.trust === undefined ? {} : { proxyTrust: parseTrustProxy(s.trust, 'http.trustProxy') }) },
    body: s.body,
  }) as unknown as Request;

describe('authn-oidc route arguments', () => {
  afterEach(disposeTestApps);

  async function requestArg(o: { env?: string; publicOrigin?: string } = {}): Promise<{ arg: OidcRequestArg; lines: string[] }> {
    const app = await oidcApp(o.env ?? 'test', o.publicOrigin === undefined ? {} : { http: { publicOrigin: o.publicOrigin } }, [[OidcProviders, { env: o.env ?? 'test' }]]);
    const arg = await app.resolve(OidcRequestArg);
    const lines: string[] = [];
    Object.defineProperty(arg, 'Log', { value: recordingLog(lines) });
    return { arg, lines };
  }

  async function read(arg: RouteArgs, sent: Sent, param: Partial<IRouteParameter>): Promise<unknown> {
    return (await arg.extract({} as never, [], { Index: 1, Name: 'request', Type: '', RuntimeType: Object, ...param }, requestOf(sent), {} as never, {} as IRoute)).Args;
  }

  const refusalOf = (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

  describe('@FlowRequest', () => {
    const flow = (arg: OidcRequestArg, sent: Sent, options: FlowRequestOptions = {}) => read(arg, sent, { Options: options }) as Promise<OidcRequest>;

    it('gives the request: client, navigation, no session', async () => {
      const { arg } = await requestArg();
      const r = await flow(arg, { headers: { 'user-agent': 'UA', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'same-origin' } });
      expect(r).to.deep.include({ origin: 'http://app.example.test', ownOrigin: 'http://app.example.test', navigation: true, fetchSite: 'same-origin', session: null, cookies: {} });
      expect(r.ctx).to.deep.include({ ip: '192.0.2.1', userAgent: 'UA', purpose: 'login' });
    });

    it('reads forwarded headers only through the proxy trust RealIp stored on the request', async () => {
      const { arg } = await requestArg();
      const headers = { host: 'backend:3000', 'x-forwarded-host': 'public.example.test', 'x-forwarded-proto': 'https' };
      expect((await flow(arg, { headers, trust: '10.0.0.0/8' })).origin).to.eq('https://public.example.test');
      expect((await flow(arg, { headers, trust: ['192.0.2.1'] })).origin).to.eq('http://backend:3000');
      expect((await flow(arg, { headers })).origin, 'without RealIp no proxy is trusted').to.eq('http://backend:3000');
      expect((await flow(arg, { headers: { host: 'evil.example/x' } })).origin).to.eq(undefined);
    });

    it('keeps the length limits of the headers; the cookie counts only where the flow cookie is read', async () => {
      const { arg } = await requestArg();
      for (const [name, max] of [['host', 2048], ['x-forwarded-proto', 2048], ['x-forwarded-host', 2048], ['user-agent', 16384], ['accept', 16384], ['sec-fetch-mode', 16384], ['sec-fetch-site', 16384]] as const) {
        expect(await refusalOf(flow(arg, { headers: { [name]: 'a'.repeat(max + 1) } })), name).to.be.instanceOf(ValidationFailed);
      }
      const cookie = `a=${'a'.repeat(16384)}`;
      expect((await flow(arg, { headers: { cookie } })).cookies).to.deep.eq({});
      expect(await refusalOf(flow(arg, { headers: { cookie } }, { flowCookie: true }))).to.be.instanceOf(ValidationFailed);
      expect((await flow(arg, { headers: { cookie: 'ssid=s; spinajs-oidc=f' } }, { flowCookie: true })).cookies).to.deep.eq({ 'spinajs-oidc': 'f' });
    });

    it('warns once in production for an http authn.http.publicOrigin, as for an http request origin', async () => {
      for (const publicOrigin of ['http://app.example.test', undefined]) {
        const { arg, lines } = await requestArg({ env: 'production', publicOrigin });
        await flow(arg, {});
        await flow(arg, {});
        expect(lines).to.have.length(1);
        expect(lines[0]).to.contain('authn.http.publicOrigin').and.contain('http origin');
      }
      const relaxed = await requestArg({ env: 'development', publicOrigin: 'http://app.example.test' });
      await flow(relaxed.arg, {});
      expect(relaxed.lines).to.deep.eq([]);
    });
  });

  describe('@LogoutForm', () => {
    const form = (arg: OidcLogoutFormArg, type: string, body: object | undefined = { logout_token: 'a.b.c' }) => read(arg, { headers: { 'content-type': type }, body }, { Name: 'form', RuntimeType: BackchannelForm });

    it('takes a form with a logout_token and refuses another content type or body', async () => {
      const arg = await (await oidcApp('test', {}, [])).resolve(OidcLogoutFormArg);
      expect(await form(arg, `${FORM}; charset=UTF-8`)).to.be.instanceOf(BackchannelForm).and.deep.include({ logout_token: 'a.b.c' });
      expect(await refusalOf(form(arg, 'application/json'))).to.be.instanceOf(InvalidArgument);
      expect(await refusalOf(form(arg, `${FORM}; x=${'a'.repeat(256)}`))).to.be.instanceOf(ValidationFailed);
      expect(await refusalOf(form(arg, FORM, { other: '1' }))).to.be.instanceOf(ValidationFailed);
    });
  });
});
