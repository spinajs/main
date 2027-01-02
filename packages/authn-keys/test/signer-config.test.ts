import 'mocha';
import { expect } from 'chai';
import type { IContainer } from '@spinajs/di';
import { JwsSigner } from '@spinajs/authn/contracts';
import { AUTHN_CONFIGURATION_SCHEMA } from '@spinajs/authn/schemas';
import { generateKeyPair } from '@spinajs/authn-testing';
import { InvalidOption } from '@spinajs/exceptions';

import { AUTHN_KEYS_CONFIGURATION_SCHEMA } from '../src/schema.js';
import { LocalJwsSigner, StrictJwsVerifier } from '../src/jws/index.js';
import { privateJwkOf } from './harness.js';
import { configurationViolations, createTestApp, disposeTestApps } from '@spinajs/testing';

const SCHEMAS = [AUTHN_CONFIGURATION_SCHEMA, AUTHN_KEYS_CONFIGURATION_SCHEMA];
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'];
const TYP = 'signer-config+jwt';
const AUDIENCE = 'https://signer.example.test';

const secretOf = (kid: string, alg: 'EdDSA' | 'ES256' = 'EdDSA') => JSON.stringify(privateJwkOf(generateKeyPair(alg), kid));
const signerConfig = (signer: unknown) => ({ authn: { keys: { signer } } });
const bad = (signer: unknown) => configurationViolations({ schemas: SCHEMAS, config: signerConfig(signer) });

/** Boots with the bootstrappers, which run before the configuration is resolved. */
const boot = (config: Record<string, unknown>) => createTestApp({ scope: 'child', schemas: SCHEMAS, config });
const booted = async (signer: unknown): Promise<IContainer> => (await boot(signerConfig(signer))).container;

async function bootError(signer: unknown): Promise<string> {
  const error = await boot(signerConfig(signer)).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).to.be.instanceOf(InvalidOption);
  return String(error);
}

function headerOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as Record<string, unknown>;
}

const claims = () => {
  const iat = Math.floor(Date.now() / 1000);
  return { iss: 'signer-config', aud: AUDIENCE, iat, exp: iat + 60 };
};

describe('authn.keys.signer', () => {
  afterEach(disposeTestApps);

  describe('configuration', () => {
    it('defaults to null', async () => {
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: {} });
      expect(configuration.get('authn.keys.signer')).to.eq(null);
    });

    it('keeps a configured signer', async () => {
      const keys = [secretOf('k1'), secretOf('k2')];
      const { config: configuration } = await createTestApp({ scope: 'child', bootstrap: false, schemas: SCHEMAS, config: signerConfig({ current: 'k2', keys }) });
      expect(configuration.get('authn.keys.signer')).to.deep.eq({ current: 'k2', keys });
    });

    it('refuses a signer without current, without keys, with no keys or with an empty reference', async () => {
      const k = secretOf('k1');
      const cases: unknown[] = [{ keys: [k] }, { current: 'k1' }, { current: 'k1', keys: [] }, { current: 'k1', keys: [''] }, { current: '', keys: [k] }];
      for (const signer of cases) {
        const paths = await bad(signer);
        expect(
          paths.some((p) => p.startsWith('authn.keys.signer')),
          JSON.stringify(signer),
        ).to.eq(true);
      }
    });
  });

  describe('AuthnKeysSignerBootstrapper', () => {
    it('two keys with current k2 register a JwsSigner that signs with k2', async () => {
      const container = await booted({ current: 'k2', keys: [secretOf('k1'), secretOf('k2', 'ES256')] });

      expect(container.hasRegistered(JwsSigner, false)).to.eq(true);
      const signer = await container.resolve(JwsSigner);
      const token = await signer.sign(claims(), { typ: TYP });
      expect(headerOf(token)).to.deep.eq({ alg: 'ES256', kid: 'k2', typ: TYP });
      expect(headerOf(await signer.sign(claims(), { typ: TYP, kid: 'k1' })).kid).to.eq('k1');
    });

    it('the signer is a LocalJwsSigner and its tokens verify against its own public keys', async () => {
      const container = await booted({ current: 'k1', keys: [secretOf('k1'), secretOf('k2')] });
      const signer = await container.resolve(JwsSigner);
      expect(signer).to.be.instanceOf(LocalJwsSigner);

      const keys = new Map((await signer.publicKeys()).map((key) => [key.kid, key]));
      const verified = await (await container.resolve(StrictJwsVerifier)).verify(await signer.sign(claims(), { typ: TYP }), {
        typ: TYP,
        algorithms: ['EdDSA', 'ES256'],
        keys: async (kid) => keys.get(kid) ?? null,
        claims: (payload) => payload as unknown as ReturnType<typeof claims>,
        issuer: 'signer-config',
        audience: AUDIENCE,
        now: new Date(),
        skewSeconds: 30,
        maxLifetimeSeconds: 300,
      });
      expect(verified.ok).to.eq(true);
    });

    it('publicKeys lists k1 and k2 without any private member', async () => {
      const container = await booted({ current: 'k2', keys: [secretOf('k1'), secretOf('k2', 'ES256')] });
      const keys = await (await container.resolve(JwsSigner)).publicKeys();

      expect(keys.map((k) => k.kid)).to.have.members(['k1', 'k2']);
      for (const key of keys) {
        for (const member of PRIVATE_MEMBERS) {
          expect(key.jwk, `${key.kid}.${member}`).to.not.have.property(member);
          expect(JSON.stringify(key), `${key.kid}.${member}`).to.not.contain(`"${member}":`);
        }
      }
    });

    it('registers nothing for a null signer, which is also the default', async () => {
      for (const { container } of [await boot({}), await boot(signerConfig(null))]) {
        expect(container.hasRegistered(JwsSigner, false)).to.eq(false);
      }
    });

    it('fails when current is not one of the keys', async () => {
      expect(await bootError({ current: 'k9', keys: [secretOf('k1')] })).to.contain('k9');
    });

    it('fails on a reference that is not a private JWK, naming its position and never its value', async () => {
      const secret = 'not-json-super-secret-value';
      const error = await bootError({ current: 'k1', keys: [secretOf('k1'), secret] });
      expect(error).to.contain('authn.keys.signer.keys.1');
      expect(error).to.not.contain(secret);
    });

    it('fails on a public-only JWK without leaking the key', async () => {
      const publicOnly = Object.fromEntries(Object.entries(privateJwkOf(generateKeyPair('EdDSA'), 'k1')).filter(([member]) => member !== 'd'));
      expect(await bootError({ current: 'k1', keys: [JSON.stringify(publicOnly)] })).to.not.contain(String(publicOnly.x));
    });

    it('fails on a repeated kid', async () => {
      expect(await bootError({ current: 'k1', keys: [secretOf('k1'), secretOf('k1')] })).to.contain('twice');
    });
  });
});
