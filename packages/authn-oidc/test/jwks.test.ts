import 'mocha';
import { expect } from 'chai';
import { generateKeyPairSync } from 'node:crypto';
import { AuthenticationFailed, InvalidArgument } from '@spinajs/exceptions';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { JWTHeaderParameters } from 'jose';

import { OIDC_SIGNING_ALGORITHMS } from '../src/contracts.js';
import { OidcDiscovery } from '../src/discovery.js';
import { OidcJwks } from '../src/jwks.js';
import type { OidcTokenRules, VerifiedToken } from '../src/jwks.js';
import { FAKE_CLIENT_ID, FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';
import type { FakeIdpKey } from './support/fake-idp.js';
import { useRecordedLog } from './support/recorded-log.js';
import { rejects } from './support/rejects.js';

const T0 = Date.parse('2026-10-04T10:00:00.000Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const jwksOf = (idp: FakeIdp, relaxed = false) => new OidcJwks('corp', () => Promise.resolve(idp.jwksUri), idp, relaxed);

/** The rules of `IssuerKeys` are tested in `@spinajs/authn`; here they run with the selector of `jose`. */
describe('authn-oidc JWKS', () => {
  const log = useRecordedLog();
  let idp: FakeIdp;
  let rsa: FakeIdpKey;
  let ed: FakeIdpKey;
  let jwks: OidcJwks;

  beforeEach(async () => {
    idp = await FakeIdp.withSharedKeys();
    [rsa, ed] = idp.keys;
    jwks = jwksOf(idp);
  });

  const signed = (key: { readonly privateKey: CryptoKey }, header: JWTHeaderParameters): Promise<string> =>
    new SignJWT({ iss: FAKE_ISSUER, aud: FAKE_CLIENT_ID, iat: T0 / 1000 }).setProtectedHeader(header).sign(key.privateKey);

  const verify = (token: string, now = T0, over: Partial<OidcTokenRules> = {}): Promise<VerifiedToken> =>
    jwks.verify(token, { issuer: FAKE_ISSUER, issuerAliases: [], clientId: FAKE_CLIENT_ID, algorithms: OIDC_SIGNING_ALGORITHMS, clockSkewSeconds: 30, now: new Date(now), ...over });

  const accepted = async (token: string, now?: number): Promise<void> => {
    expect((await verify(token, now)).claims).to.have.property('iss', FAKE_ISSUER);
  };
  const refused = async (token: string, what?: string, now?: number): Promise<void> => {
    expect(await rejects(verify(token, now), what)).to.be.instanceOf(AuthenticationFailed);
  };
  const outage = async (token: string, now?: number): Promise<void> => {
    expect(await rejects(verify(token, now))).to.not.be.instanceOf(AuthenticationFailed);
  };
  const loads = (): number => idp.count(idp.jwksUri);

  describe('selection', () => {
    it('takes the key that kid names, and without a kid the only one that fits the alg', async () => {
      for (const [key, alg] of [[rsa, 'RS256'], [ed, 'EdDSA']] as const) {
        await accepted(await signed(key, { alg, kid: key.kid }));
        await accepted(await signed(key, { alg }));
      }
      expect(loads()).to.eq(1);
    });

    it('refuses a token that several keys fit, and loads nothing for it', async () => {
      idp.jwks = { keys: [rsa.publicJwk, { ...rsa.publicJwk, kid: 'second' }] };
      const token = await signed(rsa, { alg: 'RS256' });
      await refused(token);
      await refused(token, undefined, T0 + 2 * MINUTE);
      expect(loads()).to.eq(1);
    });

    it('matches the key type, the curve and the alg of the key to the alg of the token', async () => {
      const [p256, p384, pss] = await Promise.all([generateKeyPair('ES256'), generateKeyPair('ES384'), generateKeyPair('PS256')]);
      idp.jwks = {
        keys: [
          rsa.publicJwk,
          { ...(await exportJWK(p256.publicKey)), kid: 'p256' },
          { ...(await exportJWK(p384.publicKey)), kid: 'p384' },
          { ...(await exportJWK(pss.publicKey)), kid: 'any-rsa' },
          { ...generateKeyPairSync('ed448').publicKey.export({ format: 'jwk' }), kid: 'ed448' },
        ],
      };
      await accepted(await signed(p256, { alg: 'ES256', kid: 'p256' }));
      await accepted(await signed(p384, { alg: 'ES384' }));
      await accepted(await signed(pss, { alg: 'PS256', kid: 'any-rsa' }));

      await refused(await signed(p256, { alg: 'ES256', kid: 'p384' }), 'no applicable key');
      for (const kid of [rsa.kid, 'ed448']) await refused(await signed(ed, { alg: 'EdDSA', kid }), 'no applicable key');
      await refused(await signed(pss, { alg: 'PS256', kid: rsa.kid }), 'no applicable key');
    });

    it('asks for no key when the alg is not allowed', async () => {
      const hmac = await new SignJWT({}).setProtectedHeader({ alg: 'HS256', kid: rsa.kid }).sign(new Uint8Array(32));
      const none = `${Buffer.from(JSON.stringify({ alg: 'none', kid: rsa.kid })).toString('base64url')}.e30.`;
      for (const token of [hmac, none]) await refused(token, 'Algorithm');
      await rejects(verify(await signed(rsa, { alg: 'RS256', kid: rsa.kid }), T0, { algorithms: ['EdDSA'] }), 'Algorithm');
      expect(loads()).to.eq(0);
    });

    it('refuses a token that names a published key unfit for signatures, and loads nothing for it', async () => {
      idp.jwks = { keys: [{ ...rsa.publicJwk, kid: 'enc', use: 'enc' }, 42, rsa.publicJwk] };
      const token = await signed(rsa, { alg: 'RS256', kid: 'enc' });
      await refused(token);
      await refused(token, undefined, T0 + 2 * MINUTE);
      expect(loads()).to.eq(1);
      await accepted(await signed(rsa, { alg: 'RS256', kid: rsa.kid }), T0 + 2 * MINUTE);
    });
  });

  describe('loading', () => {
    it('loads the set again after an hour, and uses it for a day while the provider is down', async () => {
      const token = await signed(rsa, { alg: 'RS256', kid: rsa.kid });
      await accepted(token);
      await accepted(token, T0 + HOUR - 1);
      expect(loads()).to.eq(1);
      await accepted(token, T0 + HOUR);
      expect(loads()).to.eq(2);

      idp.fail(idp.jwksUri);
      await accepted(token, T0 + 25 * HOUR - 1);
      await outage(token, T0 + 25 * HOUR);

      idp.restore(idp.jwksUri);
      await accepted(token, T0 + 25 * HOUR + MINUTE);
    });

    it('writes one warning for each failed load, with the provider and without the address', async () => {
      idp.discovery.jwks_uri = `${idp.jwksUri}?key=of-the-address`;
      const token = await signed(rsa, { alg: 'RS256', kid: rsa.kid });
      await accepted(token);
      expect(log()).to.have.length(0);

      idp.fail(idp.jwksUri, new TypeError(`GET ${idp.jwksUri} failed`));
      for (const at of [HOUR, HOUR + SECOND, HOUR + MINUTE - 1]) await accepted(token, T0 + at);
      expect(log()).to.have.length(1);
      expect(log()[0]).to.contain("provider: 'corp'").and.contain('TypeError').and.not.contain('of-the-address').and.not.contain(token);
      await accepted(token, T0 + HOUR + MINUTE);
      expect(log()).to.have.length(2);
    });

    it('loads the set again for a token that no key fits, at most once a minute', async () => {
      await accepted(await signed(rsa, { alg: 'RS256', kid: rsa.kid }));
      idp.jwks = { keys: [rsa.publicJwk, { ...rsa.publicJwk, kid: 'rotated' }] };
      const rotated = await signed(rsa, { alg: 'RS256', kid: 'rotated' });
      await refused(rotated, 'no applicable key', T0 + MINUTE - 1);
      expect(loads()).to.eq(1);
      await accepted(rotated, T0 + MINUTE);
      expect(loads()).to.eq(2);
      for (const header of [{ alg: 'EdDSA' }, { alg: 'EdDSA', kid: rsa.kid }]) {
        await refused(await signed(ed, header), 'no applicable key', T0 + 2 * MINUTE);
      }
      expect(loads()).to.eq(3);
    });

    it('throws another error than a refused token when the provider gives no keys', async () => {
      const token = await signed(rsa, { alg: 'RS256', kid: rsa.kid });
      const answers: [number, unknown][] = [
        [503, { keys: [rsa.publicJwk] }],
        [200, [rsa.publicJwk]],
      ];
      for (const [status, json] of answers) {
        jwks = jwksOf(idp);
        idp.on(idp.jwksUri, () => ({ status, json }));
        await outage(token);
      }
    });

    it('refuses an http JWKS URI in production and allows it in development or test', async () => {
      const local = await FakeIdp.create('http://localhost:8080/realms/corp', ['EdDSA']);
      const token = await signed(local.keys[0], { alg: 'EdDSA' });
      jwks = jwksOf(local);
      await outage(token);
      expect(local.requests).to.have.length(0);
      jwks = jwksOf(local, true);
      await accepted(token);
    });

    it('refuses a time that is not finite without asking the provider', async () => {
      expect(await rejects(verify(await signed(rsa, { alg: 'RS256' }), Number.NaN))).to.be.instanceOf(InvalidArgument);
      expect(loads()).to.eq(0);
    });

    it('takes the JWKS URI from discovery', async () => {
      const discovery = new OidcDiscovery(FAKE_ISSUER, idp, false);
      jwks = new OidcJwks('corp', (now) => discovery.metadata(now).then((d) => d.jwks_uri), idp, false);
      await accepted(await signed(rsa, { alg: 'RS256', kid: rsa.kid }));
      expect(idp.requests.map((r) => r.url)).to.deep.eq([idp.discoveryUrl, idp.jwksUri]);
    });
  });
});
