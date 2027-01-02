import 'mocha';
import { expect } from 'chai';
import { InvalidConfiguration } from '@spinajs/configuration';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';

import { AUTHN_OIDC_CONFIGURATION_SCHEMA, AUTHN_OIDC_RATE_LIMITS, AUTHN_OIDC_SESSION_RATE_LIMITS, OIDC_RESERVED_PARAMS } from '../src/options/schema.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';
import { useRecordedLog } from './support/recorded-log.js';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_OIDC_CONFIGURATION_SCHEMA];
const SECRET = 'SUPER-SECRET-VALUE-42';
const TENANT = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const ISSUER = 'https://idp.example.test/realms/corp';

const client = (over: Record<string, unknown> = {}) => ({ clientId: 'canvas', clientSecret: { secret: SECRET }, ...over });
const generic = (over: Record<string, unknown> = {}) => client({ issuer: ISSUER, ...over });
const oidc = (providers: Record<string, unknown>, redirects?: Record<string, unknown>) => ({ authn: { oidc: { providers, ...(redirects ? { redirects } : {}) } } });
const bad = (providers: Record<string, unknown>, redirects?: Record<string, unknown>) => configurationViolations({ schemas: SCHEMAS, config: oidc(providers, redirects) });
const at = (name: string, key: string) => `authn.oidc.providers.${name}.${key}`;

/** Each provider is refused at its key. One app holds them all. */
async function expectRefused(cases: [provider: Record<string, unknown>, key: string][]): Promise<void> {
  const violations = await bad(Object.fromEntries(cases.map(([provider], i) => [`p${i}`, provider])));
  cases.forEach(([provider, key], i) => expect(violations, JSON.stringify(provider)).to.include(at(`p${i}`, key)));
}

describe('authn.oidc through its own schema', function () {
  this.timeout(10000);
  const logged = useRecordedLog('Configuration');
  afterEach(disposeTestApps);

  it('compiles under the app validator without strict-mode warnings', async () => {
    await configurationViolations({ schemas: SCHEMAS, config: {} });
    expect(logged().filter((line) => line.includes(AUTHN_OIDC_CONFIGURATION_SCHEMA.$id))).to.deep.eq([]);
  });

  describe('defaults', () => {
    it('gives an unconfigured authn.oidc no providers and the default redirects', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('authn.oidc')).to.deep.eq({ providers: {}, redirects: { success: '/', failure: '/' }, rateLimit: { ...AUTHN_OIDC_RATE_LIMITS, ...AUTHN_OIDC_SESSION_RATE_LIMITS } });
    });

    it('fills the redirect a configuration leaves out', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: oidc({}, { success: '/app' }) });
      expect(configuration.get('authn.oidc.redirects')).to.deep.eq({ success: '/app', failure: '/' });
    });

    it('fills the global linking switches', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('authn.linking')).to.deep.eq({ jit: false, byVerifiedEmail: false });
    });

    it('keeps required claim values as configured, with no coercion between string, number and boolean', async () => {
      const requiredClaims = { hd: 'example.com', tier: 2, staff: true, guest: false, level: 0 };
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: oidc({ corp: generic({ requiredClaims }) }) });
      expect(configuration.get('authn.oidc.providers.corp.requiredClaims')).to.deep.eq(requiredClaims);
    });
  });

  describe('violations', () => {
    it('names the provider, its name and its shape', async () => {
      const long = 'a'.repeat(60);
      const violations = await bad({ 'Corp IdP': generic(), [long]: generic(), text: 'https://idp.example.test' });
      expect(violations).to.include.members(['authn.oidc.providers.Corp IdP', `authn.oidc.providers.${long}`, 'authn.oidc.providers.text']);
      await expectRefused([
        [{ issuer: ISSUER, clientSecret: { secret: SECRET } }, 'clientId'],
        [{ issuer: ISSUER, clientId: 'c' }, 'clientSecret'],
        [generic({ clientSecret: { secret: '' } }), 'clientSecret.secret'],
        [generic({ clientSecret: { secret: null } }), 'clientSecret.secret'],
        [generic({ clientSecret: SECRET }), 'clientSecret'],
        [generic({ clientSecret: { secret: SECRET, other: 1 } }), 'clientSecret.other'],
        [generic({ flow: 'implicit' }), 'flow'],
      ]);
    });

    it('names the key an unknown authn.oidc member or redirect would be', async () => {
      expect(await configurationViolations({ schemas: SCHEMAS, config: { authn: { oidc: { providers: {}, flow: 'implicit' } } } })).to.include('authn.oidc.flow');
      expect(await bad({}, { other: '/x' })).to.include('authn.oidc.redirects.other');
    });

    it('names the source key a preset refuses or lacks', async () => {
      await expectRefused([
        [client({}), 'issuer'],
        [client({ preset: 'myidp', issuer: ISSUER }), 'preset'],
        [client({ preset: 'google', issuer: ISSUER }), 'issuer'],
        [client({ preset: 'entra' }), 'tenant'],
        [client({ preset: 'entra', tenant: 'common' }), 'tenant'],
        [client({ preset: 'keycloak', baseUrl: 'https://kc.example.test' }), 'realm'],
        [client({ preset: 'keycloak', baseUrl: 'https://kc.example.test', realm: '..' }), 'realm'],
        [client({ preset: 'auth0', domain: 'https://corp.auth0.com' }), 'domain'],
        [client({ preset: 'okta', domain: 'corp.okta.com', authorizationServer: '../x' }), 'authorizationServer'],
        [client({ preset: 'github', userinfo: false }), 'userinfo'],
        [client({ preset: 'github', issuer: ISSUER }), 'issuer'],
        [generic({ tenant: TENANT }), 'tenant'],
        [client({ preset: 'auth0', domain: 'corp.auth0.com', realm: 'x' }), 'realm'],
        [client({ preset: 'google', host: 'github.com' }), 'host'],
      ]);
    });

    it('accepts one sound config per preset', async () => {
      const sound = {
        google: client({ preset: 'google' }),
        entra: client({ preset: 'entra', tenant: TENANT }),
        keycloak: client({ preset: 'keycloak', baseUrl: 'https://kc.example.test', realm: 'corp' }),
        auth0: client({ preset: 'auth0', domain: 'corp.auth0.com:65535' }),
        okta: client({ preset: 'okta', domain: 'corp.okta.com', authorizationServer: null }),
        github: client({ preset: 'github', host: 'ghe.example.test', userinfo: true }),
        generic: generic(),
      };
      expect(await bad(sound)).to.deep.eq([]);
    });

    it('names the bad option', async () => {
      const cases: [Record<string, unknown>, string][] = [
        [{ tokenEndpointAuth: 'none' }, 'tokenEndpointAuth'],
        [{ tokenEndpointAuth: 'private_key_jwt' }, 'tokenEndpointAuth'],
        [{ scopes: 'openid email' }, 'scopes'],
        [{ scopes: ['openid', 'openid'] }, 'scopes'],
        [{ scopes: ['bad scope'] }, 'scopes.0'],
        [{ algorithms: ['HS256'] }, 'algorithms.0'],
        [{ algorithms: ['none'] }, 'algorithms.0'],
        [{ algorithms: [] }, 'algorithms'],
        [{ clockSkewSeconds: 301 }, 'clockSkewSeconds'],
        [{ clockSkewSeconds: -1 }, 'clockSkewSeconds'],
        [{ clockSkewSeconds: 1.5 }, 'clockSkewSeconds'],
        [{ userinfo: 'yes' }, 'userinfo'],
        [{ requiredClaims: { tier: {} } }, 'requiredClaims.tier'],
        [{ requiredClaims: { groups: ['admin'] } }, 'requiredClaims.groups'],
        [{ requiredClaims: { tid: null } }, 'requiredClaims.tid'],
        [{ authorizationParams: { state: 'x' } }, 'authorizationParams.state'],
        [{ authorizationParams: { ui_locales: {} } }, 'authorizationParams.ui_locales'],
        [{ claims: { typo: 'x' } }, 'claims.typo'],
        [{ claims: { subject: '' } }, 'claims.subject'],
        [{ claims: { subject: null } }, 'claims.subject'],
        [{ claims: { subject: [] } }, 'claims.subject'],
        [{ linking: { typo: true } }, 'linking.typo'],
        [{ linking: { jit: 'yes' } }, 'linking.jit'],
        [{ redirectUri: '' }, 'redirectUri'],
      ];
      await expectRefused(cases.map(([over, key]) => [generic(over), key]));
    });

    it('names every reserved authorization parameter', async () => {
      expect([...OIDC_RESERVED_PARAMS].sort()).to.deep.eq(['acr_values', 'client_id', 'code_challenge', 'code_challenge_method', 'max_age', 'nonce', 'redirect_uri', 'request', 'request_uri', 'response_mode', 'response_type', 'scope', 'state']);
      expect(Object.isFrozen(OIDC_RESERVED_PARAMS)).to.eq(true);
      const authorizationParams = Object.fromEntries(OIDC_RESERVED_PARAMS.map((param) => [param, 'x']));
      expect(await bad({ corp: generic({ authorizationParams }) })).to.include.members(OIDC_RESERVED_PARAMS.map((param) => at('corp', `authorizationParams.${param}`)));
    });

    it('names an Entra tenant that is not a GUID, and a realm or authorization server that is not one segment', async () => {
      const tenants = ['common', 'organizations', 'consumers', 'contoso.com', `${TENANT}x`, TENANT.replace(/-/g, '')];
      const realms = ['', 'a/b', '..', '.', 'a?b', 'a b'];
      const authorizationServers = ['', 'a/b', '..'];
      await expectRefused([
        ...tenants.map((tenant): [Record<string, unknown>, string] => [client({ preset: 'entra', tenant }), 'tenant']),
        ...realms.map((realm): [Record<string, unknown>, string] => [client({ preset: 'keycloak', baseUrl: 'https://kc.example.test', realm }), 'realm']),
        ...authorizationServers.map((authorizationServer): [Record<string, unknown>, string] => [client({ preset: 'okta', domain: 'corp.okta.com', authorizationServer }), 'authorizationServer']),
      ]);
    });

    it('names a domain or host that is not a plain host name with a port in 1-65535', async () => {
      const notHosts = ['https://corp.auth0.com', 'corp.auth0.com/path', 'user@corp.auth0.com', 'corp..auth0.com', '-corp.auth0.com', 'corp auth0.com', ''];
      await expectRefused(
        [...notHosts, 'corp.auth0.com:0', 'corp.auth0.com:65536', 'corp.auth0.com:99999', 'corp.auth0.com:080'].flatMap((domain): [Record<string, unknown>, string][] => [
          [client({ preset: 'auth0', domain }), 'domain'],
          [client({ preset: 'okta', domain }), 'domain'],
          [client({ preset: 'github', host: domain }), 'host'],
        ]),
      );
    });

    it('names a redirect that is not an app-relative path', async () => {
      const { config } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      const set = (key: string, value: unknown) => () => config.set(['authn', 'oidc', 'redirects', key], value);
      const notPaths = ['//evil.example.com', '/\\evil.example.com', 'https://evil.example.com', '/\t/evil.example', '/\n/evil.example', '/\r\n/evil.example', '/ /evil.example', '/a\\b', '/a\u007f', '/a\u0000', 'relative', '', 42, null];
      for (const key of ['success', 'failure']) {
        for (const value of notPaths) expect(set(key, value), JSON.stringify(value)).to.throw(InvalidConfiguration).with.nested.property('violations[0].path', `authn.oidc.redirects.${key}`);
        expect(set(key, '/app?x=1&y=%20')).to.not.throw();
      }
    });

    it('never puts a configured value into the error', async () => {
      let error: unknown;
      try {
        await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: oidc({ corp: generic({ clockSkewSeconds: 999 }) }) });
      } catch (e) {
        error = e;
      }
      expect(error).to.be.instanceOf(InvalidConfiguration);
      expect((error as Error).message).to.not.contain(SECRET);
      expect(JSON.stringify((error as InvalidConfiguration).violations)).to.not.contain(SECRET);
    });
  });
});
