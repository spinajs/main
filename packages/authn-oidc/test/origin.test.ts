import 'mocha';
import { expect } from 'chai';
import { parseTrustProxy } from '@spinajs/http';
import type { Request } from '@spinajs/http';

import { OidcProviders } from '../src/providers.js';
import type { OidcStrategy } from '../src/strategy.js';
import { readOidcOptions } from './support/oidc-config.js';
import { recordingLog } from './support/recording-log.js';
import { fakeContainer } from '@spinajs/testing';
import { bindConfigurationContainer } from '@spinajs/configuration';

class Probe extends OidcProviders {
  public readonly lines: string[] = [];
  public built: ReadonlyMap<string, OidcStrategy> = new Map();

  public override strategies(): ReadonlyMap<string, OidcStrategy> {
    return this.built;
  }

  public warnings(): string[] {
    this.warnRequestOrigins();
    return this.lines;
  }
}

const probe = (env: string | undefined, publicOrigin: string | null): Probe => {
  const p = bindConfigurationContainer(new Probe(), fakeContainer({ 'authn.http.publicOrigin': publicOrigin }));
  Object.defineProperty(p, 'Log', { value: recordingLog(p.lines) });
  p.env = env;
  return p;
};

describe('authn-oidc request origin', () => {
  describe('originsOf', () => {
    const requestOf = (headers: Record<string, string | undefined>, trust?: unknown): Request =>
      ({
        headers: { host: 'app.example.test', ...headers },
        socket: { encrypted: true, remoteAddress: '10.0.0.5' },
        storage: trust === undefined ? {} : { proxyTrust: parseTrustProxy(trust, 'http.trustProxy') },
      }) as unknown as Request;
    const originOf = (headers: Record<string, string | undefined>, trust?: unknown) => probe('production', null).originsOf(requestOf(headers, trust)).origin;
    const FORWARDED = { 'x-forwarded-host': 'public.example.test' };

    it('takes forwarded headers only through the proxy trust of the request', () => {
      expect(originOf(FORWARDED)).to.eq('https://app.example.test');
      expect(originOf(FORWARDED, '203.0.113.0/24')).to.eq('https://app.example.test');
      expect(originOf(FORWARDED, '10.0.0.0/8')).to.eq('https://public.example.test');
    });

    it('has none for a Host, or a trusted X-Forwarded-Host, that is no origin', () => {
      for (const host of ['evil.example/x', 'user@evil.example', 'evil.example:99999', '', undefined]) {
        expect(originOf({ host }), String(host)).to.eq(undefined);
      }
      expect(originOf({ 'x-forwarded-host': 'evil.example/x' }, '10.0.0.0/8')).to.eq(undefined);
      expect(originOf({ 'x-forwarded-host': 'evil.example/x' })).to.eq('https://app.example.test');
    });

    it('is authn.http.publicOrigin when set, next to the own origin of the request', () => {
      const p = probe('production', 'https://public.example.test');
      expect(p.originsOf(requestOf({ host: 'evil.example' }))).to.deep.eq({ origin: 'https://public.example.test', ownOrigin: 'https://evil.example' });
    });

    it('warns once outside development and test for an http origin, configured or from the request', () => {
      const http = { ...requestOf({}), socket: {} } as unknown as Request;
      for (const publicOrigin of ['http://app.example.test', null]) {
        const p = probe('production', publicOrigin);
        p.originsOf(http);
        p.originsOf(http);
        expect(p.lines).to.have.length(1);
        expect(p.lines[0]).to.contain('authn.http.publicOrigin').and.contain('http origin');
      }
      const relaxed = probe('development', 'http://app.example.test');
      relaxed.originsOf(http);
      expect(relaxed.lines).to.deep.eq([]);
    });
  });

  describe('OidcProviders boot warning', () => {
    const generic = (over: Record<string, unknown> = {}) => ({ issuer: 'https://idp.example.test/realms/corp', clientId: 'canvas', clientSecret: { secret: 'S'.repeat(32) }, ...over });
    const providersWith = (env: string | undefined, publicOrigin: string | null, providers: Record<string, unknown>) => {
      const p = probe(env, publicOrigin);
      p.built = new Map([...readOidcOptions({ providers }, env)].map(([name, options]) => [name, { provider: { options } } as OidcStrategy]));
      return p;
    };

    it('warns in production for each provider whose redirect URI comes from the request Host', () => {
      const lines = providersWith(undefined, null, { corp: generic(), fixed: generic({ redirectUri: 'https://app.example.test/cb' }) }).warnings();
      expect(lines).to.have.length(1);
      expect(lines[0]).to.contain('corp').and.contain('authn.http.publicOrigin').and.contain('redirectUri');
    });

    it('says nothing with authn.http.publicOrigin, with every redirectUri set, or in development and test', () => {
      expect(providersWith(undefined, 'https://app.example.test', { corp: generic() }).warnings()).to.deep.eq([]);
      expect(providersWith('production', null, { corp: generic({ redirectUri: 'https://app.example.test/cb' }) }).warnings()).to.deep.eq([]);
      expect(providersWith('test', null, { corp: generic() }).warnings()).to.deep.eq([]);
    });
  });
});
