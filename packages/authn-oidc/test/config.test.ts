import 'mocha';
import { expect } from 'chai';
import { inspect } from 'node:util';
import { InvalidOption } from '@spinajs/exceptions';
import { disposeTestApps, setPastSchema } from '@spinajs/testing';

import { OIDC_SIGNING_ALGORITHMS } from '../src/contracts.js';
import type { OidcProviderOptions } from '../src/options/options.js';
import { OIDC_PRESETS, resolveEndpoints, resolveIssuer } from '../src/presets.js';
import { readProviders } from './support/oidc-options.js';
import { useRecordedLog } from './support/recorded-log.js';

const SECRET = 'SUPER-SECRET-VALUE-42';
const TENANT = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const ISSUER = 'https://idp.example.test/realms/corp';

const client = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ clientId: 'canvas', clientSecret: { secret: SECRET }, ...over });
const generic = (over: Record<string, unknown> = {}): Record<string, unknown> => client({ issuer: ISSUER, ...over });
const keycloak = (baseUrl: string) => client({ preset: 'keycloak', baseUrl, realm: 'corp' });
const one = async (provider: Record<string, unknown>): Promise<OidcProviderOptions> => (await readProviders({ corp: provider }))('corp');

/** Each provider under a name of its own, `p0`, `p1`, ..., so one app holds them all. */
const numbered = (providers: readonly Record<string, unknown>[]) => Object.fromEntries(providers.map((p, i) => [`p${i}`, p]));

/** Asserts that `options` refuses the provider `name` with an InvalidOption that names it and `key`, and never the secret. */
function refused(options: (name: string) => OidcProviderOptions, name: string, key: string, what: unknown): void {
  let error: unknown;
  try {
    options(name);
  } catch (err) {
    error = err;
  }
  expect(error, `${key} ${JSON.stringify(what)}`).to.be.instanceOf(InvalidOption);
  expect((error as Error).message).to.contain(`authn.oidc.providers.${name}.${key}`).and.not.contain(SECRET);
}

describe('authn-oidc config', () => {
  afterEach(disposeTestApps);

  describe('defaults', () => {
    it('fills every default of a generic provider configured by its issuer only', async () => {
      const p = await one(generic());
      expect(p).to.deep.eq({
        name: 'corp',
        strategy: 'oidc:corp',
        preset: null,
        idToken: true,
        issuer: ISSUER,
        issuerAliases: [],
        endpoints: null,
        clientId: 'canvas',
        clientSecret: { secret: SECRET },
        tokenEndpointAuth: 'client_secret_basic',
        redirectUri: null,
        scopes: ['openid', 'email', 'profile'],
        claims: { subject: 'sub', email: 'email', emailVerified: 'email_verified', name: 'name', groups: 'groups' },
        algorithms: [...OIDC_SIGNING_ALGORITHMS],
        clockSkewSeconds: 30,
        userinfo: 'auto',
        requiredClaims: {},
        authorizationParams: {},
        linking: { jit: false, byVerifiedEmail: false },
        logout: { storeIdToken: false, postLogoutRedirectUri: null },
      });
      for (const part of [p, p.claims, p.scopes]) expect(Object.isFrozen(part)).to.eq(true);
    });

    it('keeps the configured values', async () => {
      const configured = {
        tokenEndpointAuth: 'client_secret_post',
        redirectUri: 'https://app.example.test/auth/oidc/corp/callback',
        scopes: ['openid', 'groups'],
        algorithms: ['EdDSA', 'RS256'],
        clockSkewSeconds: 0,
        userinfo: false,
        requiredClaims: { hd: 'example.com', tier: 2, staff: true },
        authorizationParams: { prompt: 'select_account' },
      };
      const p = await one(generic({ ...configured, claims: { groups: ['realm_access', 'roles'], name: null }, linking: { jit: true } }));
      expect(p).to.deep.include(configured);
      expect(p.claims).to.deep.eq({ subject: 'sub', email: 'email', emailVerified: 'email_verified', name: null, groups: ['realm_access', 'roles'] });
      expect(p.linking).to.deep.eq({ jit: true, byVerifiedEmail: false });
    });

    it("gives an ID token provider 'openid' when its scopes lack it", async () => {
      const options = await readProviders({ corp: generic({ scopes: ['email'] }), google: client({ preset: 'google', scopes: [] }), github: client({ preset: 'github', scopes: ['read:user'] }) });
      expect(options('corp').scopes).to.deep.eq(['openid', 'email']);
      expect(options('google').scopes).to.deep.eq(['openid']);
      expect(options('github').scopes).to.deep.eq(['read:user']);
    });

    it('takes the scopes, claims and token endpoint auth of the preset, each overridden by the config', async () => {
      const { scopes, claims } = OIDC_PRESETS.github;
      const options = await readProviders({ github: client({ preset: 'github' }), changed: client({ preset: 'github', claims: { email: null }, tokenEndpointAuth: 'client_secret_basic' }) });
      expect(options('github')).to.deep.include({ scopes: [...scopes], claims, tokenEndpointAuth: 'client_secret_post' });
      expect(options('changed')).to.deep.include({ claims: { ...claims, email: null }, tokenEndpointAuth: 'client_secret_basic' });
      expect(claims.subject).to.eq('id');
    });

    // A JS config file can hold them; JSON, which the other cases go through, cannot.
    it('ignores members set to undefined', async () => {
      const edit: NonNullable<Parameters<typeof readProviders>[1]>['edit'] = (config) => {
        for (const [key, value] of Object.entries({ preset: undefined, scopes: undefined, claims: { email: undefined } })) setPastSchema(config, `authn.oidc.providers.corp.${key}`, value);
      };
      const p = (await readProviders({ corp: generic() }, { edit }))('corp');
      expect(p).to.deep.include({ preset: null, scopes: ['openid', 'email', 'profile'] });
      expect(p.claims.email).to.eq('email');
    });

    it('keeps the client secret readable but out of JSON and inspect output', async () => {
      const p = await one(generic());
      expect(p.clientSecret.secret).to.eq(SECRET);
      expect(JSON.stringify(p)).to.not.contain(SECRET);
      expect(inspect(p, { depth: 10 })).to.not.contain(SECRET);
    });
  });

  describe('presets', () => {
    it('resolves the issuer of each preset', async () => {
      const entra = `https://login.microsoftonline.com/${TENANT}/v2.0`;
      const cases: [Record<string, unknown>, string][] = [
        [{ preset: 'google' }, 'https://accounts.google.com'],
        [{ preset: 'entra', tenant: TENANT }, entra],
        [{ preset: 'entra', tenant: TENANT.toUpperCase() }, entra],
        [{ preset: 'keycloak', baseUrl: 'https://kc.example.test', realm: 'corp' }, 'https://kc.example.test/realms/corp'],
        [{ preset: 'keycloak', baseUrl: 'https://kc.example.test/', realm: 'corp' }, 'https://kc.example.test/realms/corp'],
        [{ preset: 'keycloak', baseUrl: 'https://kc.example.test/auth//', realm: 'corp' }, 'https://kc.example.test/auth/realms/corp'],
        [{ preset: 'auth0', domain: 'corp.eu.auth0.com' }, 'https://corp.eu.auth0.com/'],
        [{ preset: 'auth0', domain: 'login.corp.example:65535' }, 'https://login.corp.example:65535/'],
        [{ preset: 'okta', domain: 'corp.okta.com' }, 'https://corp.okta.com/oauth2/default'],
        [{ preset: 'okta', domain: 'corp.okta.com', authorizationServer: 'aus1a2b3c' }, 'https://corp.okta.com/oauth2/aus1a2b3c'],
        [{ preset: 'okta', domain: 'corp.okta.com', authorizationServer: null }, 'https://corp.okta.com'],
      ];
      const options = await readProviders(numbered(cases.map(([source]) => client(source))));
      cases.forEach(([source, issuer], i) => expect(options(`p${i}`).issuer, JSON.stringify(source)).to.eq(issuer));
      expect(options('p0')).to.deep.include({ preset: 'google', idToken: true, endpoints: null, issuerAliases: ['accounts.google.com'] });
    });

    it('github resolves its OAuth2 endpoints, for github.com and an Enterprise Server host', async () => {
      const options = await readProviders({ github: client({ preset: 'github' }), ghes: client({ preset: 'github', host: 'github.corp.example', userinfo: true }) });
      expect(options('github')).to.deep.include({
        preset: 'github',
        idToken: false,
        issuer: null,
        issuerAliases: [],
        userinfo: true,
        endpoints: { authorization: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token', userinfo: 'https://api.github.com/user', issuer: 'https://github.com/login/oauth' },
      });
      expect(options('ghes').endpoints).to.deep.eq({
        authorization: 'https://github.corp.example/login/oauth/authorize',
        token: 'https://github.corp.example/login/oauth/access_token',
        userinfo: 'https://github.corp.example/api/v3/user',
        issuer: 'https://github.corp.example/login/oauth',
      });
    });

    it('has an issuer for an ID token preset only, and endpoints for github only', () => {
      expect(() => resolveIssuer({ preset: 'github' })).to.throw();
      expect(() => resolveEndpoints({ preset: 'google' })).to.throw();
    });

    it('trims a keycloak baseUrl in linear time, even on a long run of slashes not at the end', () => {
      const started = performance.now();
      const issuer = resolveIssuer({ preset: 'keycloak', baseUrl: 'https://kc.example.test' + '/'.repeat(100_000) + 'x', realm: 'corp' });
      expect(performance.now() - started).to.be.below(250);
      expect(issuer.endsWith('x/realms/corp')).to.eq(true);
      expect(resolveIssuer({ preset: 'keycloak', baseUrl: 'https://kc.example.test/x' + '/'.repeat(100_000), realm: 'corp' })).to.eq('https://kc.example.test/x/realms/corp');
    });

    it('ships one frozen preset per id, ID token presets with an issuer, github with endpoints', () => {
      expect(Object.keys(OIDC_PRESETS).sort()).to.deep.eq(['auth0', 'entra', 'github', 'google', 'keycloak', 'okta']);
      for (const [id, preset] of Object.entries(OIDC_PRESETS)) {
        expect(preset.id).to.eq(id);
        expect(Object.isFrozen(preset)).to.eq(true);
        expect(Object.isFrozen(preset.claims)).to.eq(true);
        expect(preset.idToken).to.eq(id !== 'github');
      }
      expect(OIDC_PRESETS.github.claims).to.deep.eq({ subject: 'id', email: 'email', emailVerified: null, name: 'name', groups: null });
    });
  });

  describe('what the schema cannot check (D14)', () => {
    it('refuses a subject mapped to email, upn, preferred_username, login or name (nOAuth)', async () => {
      const subjects = ['email', 'upn', 'preferred_username', 'login', 'name', 'Email', 'UPN', ['user', 'Preferred_Username'], ['profile', 'login']];
      const options = await readProviders({
        ...numbered(subjects.map((subject) => generic({ claims: { subject } }))),
        github: client({ preset: 'github', claims: { subject: 'login' } }),
        path: generic({ claims: { subject: ['email', 'id'] } }),
        oid: generic({ claims: { subject: 'oid' } }),
      });
      subjects.forEach((subject, i) => refused(options, `p${i}`, 'claims.subject', subject));
      refused(options, 'github', 'claims.subject', 'login');
      expect(options('path').claims.subject).to.deep.eq(['email', 'id']);
      expect(options('oid').claims.subject).to.eq('oid');
    });

    const notHttps: [string, string, Record<string, unknown>][] = [
      ...[
        'http://idp.example.test',
        'idp.example.test',
        '/realms/corp',
        'ftp://idp.example.test',
        'https://idp.example.test/?x=1',
        'https://idp.example.test/#x',
        'https://user:pw@idp.example.test',
        ' https://idp.example.test',
        'https://idp.example.test\\realms',
        'https://idp.example.test/real\tms',
      ].map((issuer): [string, string, Record<string, unknown>] => ['issuer', issuer, generic({ issuer })]),
      ...['http://kc.example.test', 'https://kc.example.test?x=1', 'kc.example.test'].map((baseUrl): [string, string, Record<string, unknown>] => ['baseUrl', baseUrl, keycloak(baseUrl)]),
      ...['/auth/oidc/corp/callback', 'http://app.example.test/cb', 'https://app.example.test/cb#x', 'javascript:alert(1)'].map((redirectUri): [string, string, Record<string, unknown>] => ['redirectUri', redirectUri, generic({ redirectUri })]),
    ];

    for (const env of ['production', 'staging']) {
      it(`refuses in ${env} an issuer, baseUrl or redirectUri that is not an absolute https URL`, async () => {
        const options = await readProviders(numbered(notHttps.map(([, , provider]) => provider)), { env });
        notHttps.forEach(([key, url], i) => refused(options, `p${i}`, key, url));
      });
    }

    for (const env of ['development', 'dev', 'test']) {
      it(`takes http URLs in ${env}, and still no other scheme`, async () => {
        const local = 'http://localhost:8080/realms/corp';
        const providers = { issuer: generic({ issuer: local }), base: keycloak('http://localhost:8080'), redirect: generic({ redirectUri: 'http://localhost:3000/cb' }), ftp: generic({ issuer: 'ftp://localhost/realms/corp' }) };
        const options = await readProviders(providers, { env });
        expect([options('issuer').issuer, options('base').issuer, options('redirect').redirectUri]).to.deep.eq([local, local, 'http://localhost:3000/cb']);
        refused(options, 'ftp', 'issuer', 'ftp');
      });
    }

    it('takes a redirectUri with a query', async () => {
      expect((await one(generic({ redirectUri: 'https://app.example.test/cb?tenant=a' }))).redirectUri).to.eq('https://app.example.test/cb?tenant=a');
    });

    // JSON has no NaN or Infinity, but a JS config file does, and the schema's typeof cannot refuse them.
    it('refuses a required claim that is not a finite number, naming the claim', async () => {
      const numbers = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
      const options = await readProviders(numbered(numbers.map(() => generic({ requiredClaims: { tier: 2 } }))), {
        edit: (config) => numbers.forEach((n, i) => setPastSchema(config, `authn.oidc.providers.p${i}.requiredClaims.tier`, n)),
      });
      numbers.forEach((n, i) => refused(options, `p${i}`, 'requiredClaims.tier', String(n)));
    });

    it('turns a linking switch on for what the schema coerces to true', async () => {
      expect((await one(generic({ linking: { jit: 'true', byVerifiedEmail: 1 } }))).linking).to.deep.eq({ jit: true, byVerifiedEmail: true });
    });

    describe('a provider linking switch without the global one', () => {
      const log = useRecordedLog();
      const linked = async (linking: Record<string, boolean>, global: boolean) => (await readProviders({ corp: generic({ linking }) }, { linking: { jit: global, byVerifiedEmail: global } }))('corp');

      it('is warned about', async () => {
        await linked({ jit: true, byVerifiedEmail: true }, false);
        expect(log()).to.have.length(2);
        expect(log()[0]).to.contain('authn.oidc.providers.corp.linking.jit').and.contain('authn.linking.jit');
        expect(log()[1]).to.contain('authn.oidc.providers.corp.linking.byVerifiedEmail').and.contain('authn.linking.byVerifiedEmail');
        expect(log().join('\n')).to.not.contain(SECRET);
      });

      it('is not warned about with both on, or with its own off', async () => {
        await linked({ jit: true, byVerifiedEmail: true }, true);
        await linked({ jit: false }, false);
        expect(log()).to.deep.eq([]);
      });
    });
  });
});
