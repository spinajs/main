import 'mocha';
import { expect } from 'chai';
import { Configuration, bindConfigurationContainer } from '@spinajs/configuration';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn';
import { AUTHN_JWT_CONFIGURATION_SCHEMA, AUTHN_TOKEN_CONFIGURATION_SCHEMA } from '../../src/schema.js';
import { DI } from '@spinajs/di';

import authnToken from '../../src/config/authn-token.js';
import { SecureRandomTokenProvider } from '../../src/generator.js';
import { TokenStrategy } from '../../src/strategy/TokenStrategy.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_TOKEN_CONFIGURATION_SCHEMA, AUTHN_JWT_CONFIGURATION_SCHEMA];
const bad = (authn: Record<string, unknown>) => configurationViolations({ schemas: SCHEMAS, config: { authn } });

const ISSUER = { issuer: 'https://id.example.com', audience: 'api', algorithms: ['ES256'], jwksUri: 'https://id.example.com/jwks' };
const issuers = (...items: unknown[]) => ({ jwt: { issuers: items } });

describe('authn.token and authn.jwt through the schema', () => {
  afterEach(disposeTestApps);

  describe('defaults', () => {
    it('registers the authn.token and authn.jwt fragments at import', () => {
      expect([AUTHN_TOKEN_CONFIGURATION_SCHEMA.$configurationModule, AUTHN_JWT_CONFIGURATION_SCHEMA.$configurationModule]).to.deep.eq(['authn.token', 'authn.jwt']);
      expect(DI.get(Array.ofType<unknown>('__configurationSchema__'))).to.include.members([AUTHN_TOKEN_CONFIGURATION_SCHEMA, AUTHN_JWT_CONFIGURATION_SCHEMA]);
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

    it('ships only the generator of authn.token, with the default of the schema', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(authnToken).to.have.deep.property('authn', { token: { generation: { service: 'SecureRandomTokenProvider' } } });
      expect(configuration.get('authn.token.generation')).to.deep.eq({ service: 'SecureRandomTokenProvider' });
    });

    it('gives an issuer its skew and subject claim', async () => {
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
        ['an empty audience', { ...ISSUER, audience: '' }, 'authn.jwt.issuers.0.audience'],
        ['an audience array', { ...ISSUER, audience: ['api'] }, 'authn.jwt.issuers.0.audience'],
        ['no issuer', { ...ISSUER, issuer: undefined }, 'authn.jwt.issuers.0.issuer'],
        ['an empty issuer', { ...ISSUER, issuer: '' }, 'authn.jwt.issuers.0.issuer'],
        ['HS256', { ...ISSUER, algorithms: ['HS256'] }, 'authn.jwt.issuers.0.algorithms.0'],
        ['none', { ...ISSUER, algorithms: ['none'] }, 'authn.jwt.issuers.0.algorithms.0'],
        ['an unknown algorithm', { ...ISSUER, algorithms: ['ES256', 'Ed448'] }, 'authn.jwt.issuers.0.algorithms.1'],
        ['missing algorithms', { ...ISSUER, algorithms: undefined }, 'authn.jwt.issuers.0.algorithms'],
        ['no algorithms', { ...ISSUER, algorithms: [] }, 'authn.jwt.issuers.0.algorithms'],
        ['algorithms that are no array', { ...ISSUER, algorithms: 'ES256' }, 'authn.jwt.issuers.0.algorithms'],
        ['a clock skew over 60', { ...ISSUER, clockSkewSeconds: 61 }, 'authn.jwt.issuers.0.clockSkewSeconds'],
        ['a negative clock skew', { ...ISSUER, clockSkewSeconds: -1 }, 'authn.jwt.issuers.0.clockSkewSeconds'],
        ['a fractional clock skew', { ...ISSUER, clockSkewSeconds: 1.5 }, 'authn.jwt.issuers.0.clockSkewSeconds'],
        ['an empty subject claim', { ...ISSUER, subjectClaim: '' }, 'authn.jwt.issuers.0.subjectClaim'],
        ['an empty provider', { ...ISSUER, provider: '' }, 'authn.jwt.issuers.0.provider'],
        ['a provider over 128 chars', { ...ISSUER, provider: 'p'.repeat(129) }, 'authn.jwt.issuers.0.provider'],
        ['a jwks uri that is no uri', { ...ISSUER, jwksUri: 'not a uri' }, 'authn.jwt.issuers.0.jwksUri'],
        ['an unknown key', { ...ISSUER, typo: 1 }, 'authn.jwt.issuers.0.typo'],
        ['jit with email linking', { ...ISSUER, linking: { jit: true, byVerifiedEmail: true } }, 'authn.jwt.issuers.0.linking.byVerifiedEmail'],
        ['a linking that is no object', { ...ISSUER, linking: true }, 'authn.jwt.issuers.0.linking'],
        ['a jit that is no boolean', { ...ISSUER, linking: { jit: 'sometimes' } }, 'authn.jwt.issuers.0.linking.jit'],
        ['keys next to a jwks uri', { ...ISSUER, keys: [{ kty: 'OKP' }] }, 'authn.jwt.issuers.0'],
        ['neither keys nor a jwks uri', { ...ISSUER, jwksUri: undefined }, 'authn.jwt.issuers.0'],
        ['an empty list of keys', { ...ISSUER, jwksUri: undefined, keys: [] }, 'authn.jwt.issuers.0.keys'],
        ['keys that are no array', { ...ISSUER, jwksUri: undefined, keys: { kty: 'OKP' } }, 'authn.jwt.issuers.0.keys'],
        ['a key that is no object', { ...ISSUER, jwksUri: undefined, keys: ['key'] }, 'authn.jwt.issuers.0.keys.0'],
      ];
      for (const [name, issuer, path] of cases) {
        it(`${name} at ${path}`, async () => {
          expect(await bad(issuers(issuer))).to.include(path);
        });
      }
    });

    it('refuses issuers that are no array and an issuer that is no object', async () => {
      expect(await bad({ jwt: { issuers: ISSUER } })).to.include('authn.jwt.issuers');
      for (const issuer of ['https://id.example.com', null]) expect(await bad(issuers(issuer)), String(issuer)).to.include('authn.jwt.issuers.0');
    });

    it('accepts a jwks uri alone and keys alone', async () => {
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
        [{ kty: 'RSA', n: 'abc', e: 'AQAB', d: 'secret' }, 'authn.jwt.issuers.0.keys.0'],
        [{ kty: 'oct', k: 'secret' }, 'authn.jwt.issuers.0.keys.0.kty'],
        [{ kty: 'XYZ' }, 'authn.jwt.issuers.0.keys.0.kty'],
        [{ ...key, use: 'enc' }, 'authn.jwt.issuers.0.keys.0.use'],
        [{ ...key, key_ops: ['encrypt'] }, 'authn.jwt.issuers.0.keys.0.key_ops.0'],
        ...[['sign', 'verify'], ['verify', 'encrypt'], ['verify', 'verify'], 'verify'].map((key_ops): [Record<string, unknown>, string] => [{ ...key, key_ops }, 'authn.jwt.issuers.0.keys.0.key_ops']),
        [{ ...key, ext: 'maybe' }, 'authn.jwt.issuers.0.keys.0.ext'],
        [{ ...key, alg: 'ES384' }, 'authn.jwt.issuers.0.keys.0.alg'],
      ];
      for (const [jwk, path] of cases) expect(await bad(issuers({ ...local, keys: [jwk] })), JSON.stringify(jwk)).to.include(path);
      expect(await bad(issuers({ ...local, keys: [{ ...key, use: 'sig', key_ops: ['verify'], alg: 'ES256' }] }))).to.deep.eq([]);
    });
  });

  describe('what the code still checks', () => {
    it('refuses to boot with a prefix and length that make a token over 1024 characters', async () => {
      const { container: child } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: { authn: { token: { prefix: 'p'.repeat(1000), length: 300 } } } });
      await child.resolve(Configuration);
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
  });
});
