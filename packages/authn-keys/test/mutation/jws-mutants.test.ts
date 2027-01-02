import 'mocha';
import { DI } from '@spinajs/di';
import type { JwsErrorCode } from '@spinajs/authn/contracts';
import { bites, generateKeyPair } from '@spinajs/authn-testing';
import type { HarnessFactory } from '@spinajs/authn-testing';
import { encodeB64url } from '@spinajs/util/crypto';
import { KeySignatures } from '../../src/jwk/index.js';
import { LocalJwsSigner, StrictJwsVerifier } from '../../src/jws/index.js';
import { privateJwkOf } from '../harness.js';

type Verify = StrictJwsVerifier['verify'];

/** Normalises every part to strict base64url before the verifier sees it. */
class LenientBase64 extends StrictJwsVerifier {
  override verify: Verify = (token, opts) =>
    super.verify(
      token
        .split('.')
        .map((p) => p.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_'))
        .join('.'),
      opts,
    );
}

const readInt = (der: Buffer, at: number): { value: Buffer; next: number } => {
  const length = der[at + 1];
  const raw = der.subarray(at + 2, at + 2 + length);
  const trimmed = raw[0] === 0 ? raw.subarray(1) : raw;
  return { value: Buffer.concat([Buffer.alloc(32 - trimmed.length), trimmed]), next: at + 2 + length };
};

/** Accepts DER ECDSA signatures by converting them to the 64-byte form. */
class AcceptsDer extends StrictJwsVerifier {
  override verify: Verify = (token, opts) => {
    const [h, p, s] = token.split('.');
    const sig = Buffer.from(s, 'base64url');
    if (sig.length > 64 && sig[0] === 0x30) {
      const r = readInt(sig, 2);
      const t = readInt(sig, r.next);
      return super.verify(`${h}.${p}.${encodeB64url(Buffer.concat([r.value, t.value]))}`, opts);
    }
    return super.verify(token, opts);
  };
}

interface Judged {
  readonly claims: { iss: string; aud: string; iat: number; exp: number };
  readonly nowS: number;
  readonly skew: number;
  readonly issuer: unknown;
  readonly audience: string;
}

/** Checks one claim before the verifier's own order, so two rows of the check order swap. */
const earlyCheck = (decide: (j: Judged) => JwsErrorCode | null): StrictJwsVerifier =>
  new (class extends StrictJwsVerifier {
    override verify: Verify = (token, opts) => {
      const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Judged['claims'];
      const code = decide({ claims, nowS: Math.floor(opts.now.getTime() / 1000), skew: opts.skewSeconds, issuer: opts.issuer, audience: opts.audience });
      return code ? Promise.resolve({ ok: false, code }) : super.verify(token, opts);
    };
  })();

const issuerBeforeClaims = earlyCheck((j) => (typeof j.issuer === 'string' && j.claims.iss !== j.issuer ? 'wrong_issuer' : null));
const audienceBeforeIssuer = earlyCheck((j) => (j.claims.aud !== j.audience ? 'wrong_audience' : null));
const expiryBeforeAudience = earlyCheck((j) => (j.nowS >= j.claims.exp + j.skew ? 'expired' : null));

const over =
  (verifier: StrictJwsVerifier): HarnessFactory =>
  async () => {
    Object.assign(verifier, { Signatures: await DI.resolve(KeySignatures) });
    return { jws: { verifier, signer: new LocalJwsSigner([privateJwkOf(generateKeyPair('EdDSA'))]) } };
  };

const good = over(new StrictJwsVerifier());

describe('JWS mutation checks', function () {
  this.timeout(60_000);

  for (const row of ['bad base64url', 'trailing =']) {
    it(`lenient base64 decoding fails the row "${row}"`, () => bites(`A17 JwsVerifier reports malformed: ${row}`, good, over(new LenientBase64())));
  }
  it('accepting DER signatures fails the DER row', () => bites('A17 JwsVerifier reports malformed: ES256 DER signature', good, over(new AcceptsDer())));
  it('issuer before claims fails its order row', () => bites('A17 JwsVerifier reports invalid_claims: lifetime over max beats wrong issuer', good, over(issuerBeforeClaims)));
  it('audience before issuer fails its order row', () => bites('A17 JwsVerifier reports wrong_issuer: wrong issuer beats wrong audience', good, over(audienceBeforeIssuer)));
  it('expiry before audience fails its order row', () => bites('A17 JwsVerifier reports wrong_audience: wrong audience beats expired', good, over(expiryBeforeAudience)));
});
