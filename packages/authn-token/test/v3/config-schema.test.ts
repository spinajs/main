import 'mocha';
import { expect } from 'chai';
import { generateKeyPairSync } from 'node:crypto';
import { Configuration, bindConfigurationContainer } from '@spinajs/configuration';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn';
import { AUTHN_JWT_CONFIGURATION_SCHEMA, AUTHN_TOKEN_CONFIGURATION_SCHEMA } from '../../src/schema.js';
import { AuthnTokenConfigBootstrapper } from '../../src/bootstrap.js';
import { registeredSchemasAfter } from '../support/registered-schemas.js';

import authnToken from '../../src/config/authn-token.js';
import { SecureRandomTokenProvider } from '../../src/generator.js';
import { JwtBearerStrategy } from '../../src/jwt/JwtBearerStrategy.js';
import { TokenStrategy } from '../../src/strategy/TokenStrategy.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_TOKEN_CONFIGURATION_SCHEMA, AUTHN_JWT_CONFIGURATION_SCHEMA];
const bad = (authn: Record<string, unknown>) => configurationViolations({ schemas: SCHEMAS, config: { authn } });

const ISSUER = { issuer: 'https://id.example.com', audience: 'api', algorithms: ['ES256'], jwksUri: 'https://id.example.com/jwks' };
const issuers = (...items: Record<string, unknown>[]) => ({ jwt: { issuers: items } });

async function jwtBootError(...items: Record<string, unknown>[]): Promise<string> {
  const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: issuers(...items) } });
  try {
    await bindConfigurationContainer(new JwtBearerStrategy(), child).resolve();
    return '';
  } catch (e) {
    return String(e);
  }
}

describe('authn.token and authn.jwt through the schema', () => {
  afterEach(disposeTestApps);

  describe('defaults', () => {
    it('AuthnTokenConfigBootstrapper registers the authn.token and authn.jwt fragments', () => {
      expect([AUTHN_TOKEN_CONFIGURATION_SCHEMA.$configurationModule, AUTHN_JWT_CONFIGURATION_SCHEMA.$configurationModule]).to.deep.eq(['authn.token', 'authn.jwt']);
      expect(registeredSchemasAfter(() => new AuthnTokenConfigBootstrapper().bootstrap())).to.include.members([AUTHN_TOKEN_CONFIGURATION_SCHEMA, AUTHN_JWT_CONFIGURATION_SCHEMA]);
    });

    it('with no user config, the effective authn.token and authn.jwt equal the defaults of the former single authn schema', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('authn.token')).to.deep.eq({
        prefix: 'spt_',
        length: 32,
        generation: { service: 'SecureRandomTokenProvider' },
        maxTtlDays: 90,
        defaultTtlDays: 30,
        agentMaxTtlMinutes: 1440,
        headerName: 'x-api-key',
        lastUsedUpdateInterval: 60,
        cache: { ttlSeconds: 10, maxEntries: 10000 },
      });
      expect(configuration.get('authn.jwt')).to.deep.eq({ issuers: [] });
    });

    it('fills authn.token in whole', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('authn.token')).to.deep.include({ prefix: 'spt_', length: 32, maxTtlDays: 90, defaultTtlDays: 30, agentMaxTtlMinutes: 1440, headerName: 'x-api-key', lastUsedUpdateInterval: 60 });
    });

    it('ships only the generator of authn.token, with the default of the schema', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(authnToken).to.have.deep.property('authn', { token: { generation: { service: 'SecureRandomTokenProvider' } } });
      expect(configuration.get('authn.token.generation')).to.deep.eq({ service: 'SecureRandomTokenProvider' });
    });

    it('ships no rbac root key and no AccessToken queue routing', () => {
      expect(authnToken).to.not.have.property('rbac');
      expect(Object.keys((authnToken as Record<string, any>).queue?.routing ?? {}).filter((k) => k.startsWith('AccessToken'))).to.deep.eq([]);
    });

    it('has no issuer by default, and gives an issuer its skew and subject claim', async () => {
      expect((await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} })).config.get('authn.jwt.issuers')).to.deep.eq([]);
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: issuers(ISSUER) } });
      expect(configuration.get('authn.jwt.issuers.0')).to.deep.include({ clockSkewSeconds: 30, subjectClaim: 'sub' });
    });
  });

  describe('authn.token violations', () => {
    describe('names the bad key', () => {
      const cases: [Record<string, unknown>, string][] = [
        [{ prefix: '' }, 'authn.token.prefix'],
        [{ length: 31 }, 'authn.token.length'],
        [{ length: 32.5 }, 'authn.token.length'],
        [{ maxTtlDays: 0 }, 'authn.token.maxTtlDays'],
        [{ defaultTtlDays: 0 }, 'authn.token.defaultTtlDays'],
        [{ agentMaxTtlMinutes: 0 }, 'authn.token.agentMaxTtlMinutes'],
        [{ headerName: '' }, 'authn.token.headerName'],
        [{ lastUsedUpdateInterval: -1 }, 'authn.token.lastUsedUpdateInterval'],
        [{ lastUsedUpdateInterval: 'sixty' }, 'authn.token.lastUsedUpdateInterval'],
        [{ generation: { service: '' } }, 'authn.token.generation.service'],
        [{ cache: { ttlSeconds: -1 } }, 'authn.token.cache.ttlSeconds'],
        [{ cache: { ttlSeconds: 1.5 } }, 'authn.token.cache.ttlSeconds'],
        [{ cache: { ttlSeconds: 301 } }, 'authn.token.cache.ttlSeconds'],
        [{ cache: { maxEntries: 0 } }, 'authn.token.cache.maxEntries'],
      ];
      for (const [token, path] of cases) {
        it(`${JSON.stringify(token)} at ${path}`, async () => {
          expect(await bad({ token })).to.include(path);
        });
      }
    });
  });

  describe('authn.jwt.issuers violations', () => {
    describe('names the bad member', () => {
      const cases: [string, Record<string, unknown>, string][] = [
        ['no audience', { ...ISSUER, audience: undefined }, 'authn.jwt.issuers.0.audience'],
        ['an empty issuer', { ...ISSUER, issuer: '' }, 'authn.jwt.issuers.0.issuer'],
        ['HS256', { ...ISSUER, algorithms: ['HS256'] }, 'authn.jwt.issuers.0.algorithms.0'],
        ['no algorithms', { ...ISSUER, algorithms: [] }, 'authn.jwt.issuers.0.algorithms'],
        ['a clock skew over 60', { ...ISSUER, clockSkewSeconds: 61 }, 'authn.jwt.issuers.0.clockSkewSeconds'],
        ['an empty subject claim', { ...ISSUER, subjectClaim: '' }, 'authn.jwt.issuers.0.subjectClaim'],
        ['a provider over 128 chars', { ...ISSUER, provider: 'p'.repeat(129) }, 'authn.jwt.issuers.0.provider'],
        ['a jwks uri that is no uri', { ...ISSUER, jwksUri: 'not a uri' }, 'authn.jwt.issuers.0.jwksUri'],
        ['an unknown key', { ...ISSUER, typo: 1 }, 'authn.jwt.issuers.0.typo'],
        ['jit with email linking', { ...ISSUER, linking: { jit: true, byVerifiedEmail: true } }, 'authn.jwt.issuers.0.linking.byVerifiedEmail'],
        ['a jit that is no boolean', { ...ISSUER, linking: { jit: 'sometimes' } }, 'authn.jwt.issuers.0.linking.jit'],
        ['keys next to a jwks uri', { ...ISSUER, keys: [{ kty: 'OKP' }] }, 'authn.jwt.issuers.0'],
        ['neither keys nor a jwks uri', { ...ISSUER, jwksUri: undefined }, 'authn.jwt.issuers.0'],
      ];
      for (const [name, issuer, path] of cases) {
        it(`${name} at ${path}`, async () => {
          expect(await bad(issuers(issuer))).to.include(path);
        });
      }
    });

    it("refuses 'none', both key sources and an issuer with neither; accepts either source alone", async () => {
      expect(await bad(issuers({ ...ISSUER, algorithms: ['none'] }))).to.include('authn.jwt.issuers.0.algorithms.0');
      expect(await bad(issuers({ ...ISSUER, keys: [{ kty: 'OKP' }] }))).to.include('authn.jwt.issuers.0');
      expect(await bad(issuers({ ...ISSUER, jwksUri: undefined }))).to.include('authn.jwt.issuers.0');
      const issuer = { ...ISSUER, algorithms: ['EdDSA', 'ES256', 'RS256'], clockSkewSeconds: 30, subjectClaim: 'sub', provider: 'jwt:https://id.example.com' };
      expect(await bad(issuers(issuer))).to.deep.eq([]);
      expect(await bad(issuers({ ...issuer, jwksUri: undefined, keys: [{ kty: 'OKP', crv: 'Ed25519', x: 'abc' }] }))).to.deep.eq([]);
    });

    it('refuses a repeated issuer', async () => {
      expect(await bad(issuers(ISSUER, { ...ISSUER, audience: 'other' }))).to.include('authn.jwt.issuers');
    });

    it('names a key that is private, symmetric, of another use or of an unknown type', async () => {
      const local = { ...ISSUER, jwksUri: undefined, algorithms: ['ES256'] };
      const key = { kty: 'EC', crv: 'P-256', x: 'abc', y: 'def' };
      const cases: [Record<string, unknown>, string][] = [
        [{ ...key, d: 'secret' }, 'authn.jwt.issuers.0.keys.0'],
        [{ kty: 'oct', k: 'secret' }, 'authn.jwt.issuers.0.keys.0.kty'],
        [{ ...key, use: 'enc' }, 'authn.jwt.issuers.0.keys.0.use'],
        [{ ...key, key_ops: ['sign', 'verify'] }, 'authn.jwt.issuers.0.keys.0.key_ops'],
        [{ ...key, ext: 'maybe' }, 'authn.jwt.issuers.0.keys.0.ext'],
        [{ ...key, alg: 'ES384' }, 'authn.jwt.issuers.0.keys.0.alg'],
      ];
      for (const [jwk, path] of cases) expect(await bad(issuers({ ...local, keys: [jwk] })), path).to.include(path);
      expect(await bad(issuers({ ...local, keys: [{ ...key, use: 'sig', key_ops: ['verify'], alg: 'ES256' }] }))).to.deep.eq([]);
    });
  });

  describe('what the code still checks', () => {
    it('refuses a prefix and length that make a token over 1024 characters', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { token: { prefix: 'p'.repeat(1000), length: 300 } } } });
      await child.resolve(Configuration);
      const provider = bindConfigurationContainer(new SecureRandomTokenProvider(), child);
      let error: unknown;
      try {
        await provider.generate();
      } catch (e) {
        error = e;
      }
      expect(String(error)).to.contain('longer than 1024');
      const strategy = bindConfigurationContainer(new TokenStrategy(), child);
      let boot1: unknown;
      try {
        await strategy.resolve();
      } catch (e) {
        boot1 = e;
      }
      expect(String(boot1)).to.contain('longer than 1024');
    });

    it('reads the configured token format through @Config', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { token: { prefix: 'acme_', length: 48 } } } });
      const token = await bindConfigurationContainer(new SecureRandomTokenProvider(), child).generate();
      expect(token.Plaintext.startsWith('acme_')).to.eq(true);
      expect(token.Plaintext.length).to.eq('acme_'.length + Math.ceil((48 * 4) / 3));
    });

    it("refuses an issuer whose derived provider is another issuer's provider", async () => {
      expect(await jwtBootError({ ...ISSUER, provider: 'jwt:https://other.example.com' }, { ...ISSUER, issuer: 'https://other.example.com' })).to.match(/provider jwt:https:\/\/other\.example\.com is used by another issuer/);
    });

    // uniqueItemProperties counts a missing member as a value, so a repeated explicit provider is a code check.
    it('refuses a repeated explicit provider, and takes two issuers that both derive theirs', async () => {
      const other = { ...ISSUER, issuer: 'https://other.example.com' };
      expect(await jwtBootError({ ...ISSUER, provider: 'shared' }, { ...other, provider: 'shared' })).to.match(/provider shared is used by another issuer/);
      expect(await bad(issuers(ISSUER, other))).to.deep.eq([]);
      expect(await jwtBootError(ISSUER, other)).to.eq('');
    });

    it('refuses a derived provider over 128 characters', async () => {
      expect(await jwtBootError({ ...ISSUER, issuer: `https://${'i'.repeat(120)}.test` })).to.contain('provider must be at most 128 characters');
    });

    it('refuses an RSA key under 2048 bits and a key that fits none of the algorithms', async () => {
      const small = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'jwk' });
      const okp = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' });
      const local = { issuer: 'https://id.example.com', audience: 'api' };
      expect(await jwtBootError({ ...local, algorithms: ['RS256'], keys: [small] })).to.contain('under 2048 bits');
      expect(await jwtBootError({ ...local, algorithms: ['ES256'], keys: [okp] })).to.contain('fits none of the issuer');
      expect(await jwtBootError({ ...local, algorithms: ['EdDSA'], keys: [okp] })).to.eq('');
    });

    it('refuses a jwksUri that is neither https nor a loopback http', async () => {
      expect(await jwtBootError({ ...ISSUER, jwksUri: 'http://id.example.com/jwks' })).to.contain('jwksUri must use https');
    });
  });
});
