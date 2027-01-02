import 'mocha';
import { expect } from 'chai';
import { MemoryNonceStore, NonceStore } from '@spinajs/authn';
import { parseTrustProxy } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { disposeTestApps } from '@spinajs/testing';

import { OidcHttpClient } from '../src/http/client.js';
import { OidcProviders } from '../src/providers.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';
import { oidcApp, useNoAppEnv } from './support/oidc-app.js';
import { useRecordedLog } from './support/recorded-log.js';

/** The providers of an app in `env`, read at its boot. Without `env` the process names it. */
async function providersIn(env: string | undefined, publicOrigin: string | null, providers: Record<string, unknown> = {}): Promise<OidcProviders> {
  const app = await oidcApp(env, { http: { publicOrigin }, oidc: { providers } }, [
    [OidcHttpClient, new FakeIdp()],
    [NonceStore, new MemoryNonceStore()],
  ]);
  return app.resolve(OidcProviders);
}

describe('authn-oidc request origin', () => {
  const log = useRecordedLog();
  afterEach(disposeTestApps);

  describe('originsOf', () => {
    const requestOf = (headers: Record<string, string | undefined>, trust?: unknown): Request =>
      ({
        headers: { host: 'app.example.test', ...headers },
        socket: { encrypted: true, remoteAddress: '10.0.0.5' },
        storage: trust === undefined ? {} : { proxyTrust: parseTrustProxy(trust, 'http.trustProxy') },
      }) as unknown as Request;
    const FORWARDED = { 'x-forwarded-host': 'public.example.test' };

    it('takes forwarded headers only through the proxy trust of the request', async () => {
      const providers = await providersIn('production', null);
      const originOf = (trust?: unknown) => providers.originsOf(requestOf(FORWARDED, trust)).origin;
      expect(originOf()).to.eq('https://app.example.test');
      expect(originOf('203.0.113.0/24')).to.eq('https://app.example.test');
      expect(originOf('10.0.0.0/8')).to.eq('https://public.example.test');
    });

    it('has none for a Host, or a trusted X-Forwarded-Host, that is no origin', async () => {
      const providers = await providersIn('production', null);
      const originOf = (headers: Record<string, string | undefined>, trust?: unknown) => providers.originsOf(requestOf(headers, trust)).origin;
      for (const host of ['evil.example/x', 'user@evil.example', 'evil.example:99999', '', undefined]) {
        expect(originOf({ host }), String(host)).to.eq(undefined);
      }
      expect(originOf({ 'x-forwarded-host': 'evil.example/x' }, '10.0.0.0/8')).to.eq(undefined);
      expect(originOf({ 'x-forwarded-host': 'evil.example/x' })).to.eq('https://app.example.test');
    });

    it('is authn.http.publicOrigin when set, next to the own origin of the request', async () => {
      const providers = await providersIn('production', 'https://public.example.test');
      expect(providers.originsOf(requestOf({ host: 'evil.example' }))).to.deep.eq({ origin: 'https://public.example.test', ownOrigin: 'https://evil.example' });
    });

    const http = { ...requestOf({}), socket: {} } as unknown as Request;
    for (const [from, publicOrigin] of [
      ['configured', 'http://app.example.test'],
      ['from the request', null],
    ] as const) {
      it(`warns once outside development and test for an http origin ${from}`, async () => {
        const providers = await providersIn('production', publicOrigin);
        providers.originsOf(http);
        providers.originsOf(http);
        expect(log()).to.have.length(1);
        expect(log()[0]).to.contain('authn.http.publicOrigin').and.contain('http origin');
      });
    }

    it('says nothing about an http origin in development', async () => {
      (await providersIn('development', 'http://app.example.test')).originsOf(http);
      expect(log()).to.deep.eq([]);
    });
  });

  describe('OidcProviders boot warning', () => {
    useNoAppEnv();

    const generic = { issuer: FAKE_ISSUER, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } };
    const fixed = { ...generic, redirectUri: 'https://app.example.test/cb' };

    for (const [when, env] of [
      ['in production', 'production'],
      ['where no env is named', undefined],
    ] as const) {
      it(`warns ${when} for each provider whose redirect URI comes from the request Host`, async () => {
        await providersIn(env, null, { corp: generic, fixed });
        expect(log()).to.have.length(1);
        expect(log()[0]).to.contain('corp').and.contain('authn.http.publicOrigin').and.contain('redirectUri');
      });
    }

    for (const [when, env, publicOrigin, provider] of [
      ['with authn.http.publicOrigin', 'production', 'https://app.example.test', generic],
      ['with every redirectUri set', 'production', null, fixed],
      ['in test', 'test', null, generic],
    ] as const) {
      it(`says nothing ${when}`, async () => {
        await providersIn(env, publicOrigin, { corp: provider });
        expect(log()).to.deep.eq([]);
      });
    }
  });
});
