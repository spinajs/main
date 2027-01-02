import { isIPv4 } from 'node:net';
import { Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import '../register-schema.js';
import { InvalidOption, UnexpectedServerError, errorCode } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { _is_string, _max_length, _reg_match, _try_check_arg, toEpochMs } from '@spinajs/util';
import { sha256 } from '@spinajs/util/crypto';
import { AuthenticationStrategy } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, ExternalSubject, StrategyOutcome, ThrottleKey } from '@spinajs/authn/contracts';
import { IssuerKeys, usableJwk } from '@spinajs/authn/issuer-keys';
import type { IssuerKeyHeader } from '@spinajs/authn/issuer-keys';
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import type { JWK } from 'jose';

/** One item of `authn.jwt.issuers` (design §22.5). Exactly one of `jwksUri` and `keys`. */
export interface JwtIssuerConfig {
  issuer: string;
  audience: string;
  jwksUri?: string;
  keys?: JWK[];
  algorithms: string[];
  /** Integer 0–60, default 30. */
  clockSkewSeconds?: number;
  /** Default `sub`. */
  subjectClaim?: string;
  /** Default `jwt:<issuer>`; the IdentityLink provider. */
  provider?: string;
  /**
   * JIT provisioning of an unlinked subject needs this and `authn.linking.jit` (K6); default off. There is no
   * `byVerifiedEmail`: a bearer JWT never links by its email.
   */
  linking?: { jit?: boolean };
}

/** An issuer item after the schema: its defaults are filled in. */
type ConfiguredIssuer = JwtIssuerConfig & Required<Pick<JwtIssuerConfig, 'clockSkewSeconds' | 'subjectClaim'>>;

type KeyOfIssuer = (header: IssuerKeyHeader, now: number) => Promise<CryptoKey>;

interface Issuer {
  readonly issuer: string;
  readonly audience: string;
  readonly algorithms: readonly string[];
  readonly clockSkewSeconds: number;
  readonly subjectClaim: string;
  readonly provider: string;
  readonly jit: boolean;
  readonly keyFor: KeyOfIssuer;
}

export const MAX_JWT_LENGTH = 8192;
const JWT_FORMAT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;
/** authn_identity column widths. */
const MAX_PROVIDER = 128;
const MAX_SUBJECT = 255;
const MAX_EMAIL = 255;

const JWKS_MAX_AGE_MS = 600_000;
const JWKS_TIMEOUT_MS = 5_000;

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || (isIPv4(hostname) && hostname.startsWith('127.'));
}

async function fetchJwks(url: URL): Promise<unknown> {
  const response = await fetch(url, { headers: { accept: 'application/json, application/jwk-set+json' }, redirect: 'manual', signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) });
  if (response.status !== 200) {
    throw new UnexpectedServerError(`JWKS answered HTTP ${response.status}`);
  }
  return response.json();
}

/** A typ compares case-insensitively and may omit `application/` (RFC 7515 §4.1.9). */
const sameTyp = (a: string, b: string): boolean => normalTyp(a) === normalTyp(b);
const normalTyp = (typ: string): string => typ.toLowerCase().replace(/^application\//, '');

/**
 * Optional JWT bearer from configured issuers (design §22.9, A16). Answers the token's subject as an external
 * subject; AuthnService maps it through IdentityLinkStore (and JIT). Shares the `bearer` kind with TokenStrategy,
 * so a value outside the JWT format is `unsupported_credentials` without any I/O and the dispatch passes it on.
 */
@Injectable(AuthenticationStrategy)
export class JwtBearerStrategy extends AuthenticationStrategy {
  public readonly name = 'jwt';
  public readonly kinds: readonly string[] = ['bearer'];
  public readonly interactive = false;

  @Config('authn.jwt.issuers')
  protected Issuers: ConfiguredIssuer[];

  @Config('authn.keys.assertion.typ')
  protected ClientAssertionTyp: string;

  @Logger('authn-token')
  protected Log: Log;

  protected issuers = new Map<string, Issuer>();

  /** Fails boot on an issuer the schema cannot judge; builds one key resolver per issuer and keeps it, so its JWKS cache lives. */
  public async resolve(): Promise<void> {
    const issuers = new Map<string, Issuer>();
    const providers = new Set<string>();
    for (const [i, item] of this.Issuers.entries()) {
      const at = `authn.jwt.issuers[${i}]`;
      const issuer = await this.issuerOf(item, at);
      // A shared provider would let one issuer claim the subjects, and so the links, of another. The schema cannot
      // judge it: a derived provider is not in the config, and uniqueItemProperties counts a missing provider as a value.
      if (providers.has(issuer.provider)) {
        throw new InvalidOption(`${at}: provider ${issuer.provider} is used by another issuer`);
      }
      issuers.set(issuer.issuer, issuer);
      providers.add(issuer.provider);
    }
    this.issuers = issuers;
    await super.resolve();
  }

  protected async issuerOf(o: ConfiguredIssuer, at: string): Promise<Issuer> {
    const provider = o.provider ?? `jwt:${o.issuer}`;
    // The schema bounds an explicit provider; a derived one is the issuer plus a prefix.
    if (provider.length > MAX_PROVIDER) {
      throw new InvalidOption(`${at}.provider must be at most ${MAX_PROVIDER} characters`);
    }
    const algorithms = [...o.algorithms];
    const keyFor = o.jwksUri !== undefined ? this.remoteOf(o.jwksUri, o.issuer, at) : await this.localOf(o.keys ?? [], algorithms, at);
    return { issuer: o.issuer, audience: o.audience, algorithms, clockSkewSeconds: o.clockSkewSeconds, subjectClaim: o.subjectClaim, provider, jit: o.linking?.jit === true, keyFor };
  }

  protected remoteOf(jwksUri: string, issuer: string, at: string): KeyOfIssuer {
    let url: URL;
    try {
      url = new URL(jwksUri);
    } catch {
      throw new InvalidOption(`${at}.jwksUri must be a URL`);
    }
    if (!(url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname)))) {
      throw new InvalidOption(`${at}.jwksUri must use https (http only for a loopback host)`);
    }
    const keys = new IssuerKeys({
      load: () => fetchJwks(url),
      select: createLocalJWKSet,
      maxAgeMs: JWKS_MAX_AGE_MS,
      // A key its issuer withdrew must not live on while the host is down.
      serveForMs: JWKS_MAX_AGE_MS,
      onFailure: (err) => this.Log.warn({ error: err, issuer }, 'Could not fetch the JWKS of JWT issuer ${issuer}'),
    });
    return (header, now) => keys.key(header, now);
  }

  /** Refuses a key that could verify no token of the issuer, so a config error does not look like an attack. The schema has judged the member shapes. */
  protected async localOf(keys: JWK[], algorithms: readonly string[], at: string): Promise<KeyOfIssuer> {
    for (const [j, key] of keys.entries()) {
      if (!usableJwk(key)) {
        throw new InvalidOption(`${at}.keys[${j}] is not a valid public JWK, or an RSA key under 2048 bits`);
      }
      const alone = createLocalJWKSet({ keys: [key] });
      const fits = await Promise.allSettled(algorithms.map((alg) => alone({ alg, kid: key.kid })));
      if (!fits.some(({ status }) => status === 'fulfilled')) {
        throw new InvalidOption(`${at}.keys[${j}] fits none of the issuer's algorithms`);
      }
    }
    const select = createLocalJWKSet({ keys });
    return (header) => select(header);
  }

  /** True only for a bearer value in the JWT format while issuers are configured. */
  public accepts(c: Credentials): boolean {
    return this.tokenOf(c) !== null;
  }

  /** Reads the credential once, as TokenStrategy does; a hostile object reads as "not ours". */
  protected tokenOf(c: Credentials): string | null {
    try {
      if (this.issuers.size === 0 || typeof c !== 'object' || c === null || c.kind !== 'bearer') {
        return null;
      }
      const [ok, token] = _try_check_arg(_is_string(_max_length(MAX_JWT_LENGTH), _reg_match(JWT_FORMAT)))((c as { token?: unknown }).token, 'token');
      return ok ? (token as string) : null;
    } catch {
      return null;
    }
  }

  /** JIT only for an issuer whose `linking.jit` is on; never by email. */
  public linkingFor(external: ExternalSubject): { jit: boolean; byVerifiedEmail: boolean } {
    const issuer = [...this.issuers.values()].find((i) => i.provider === external?.provider);
    return { jit: issuer?.jit === true, byVerifiedEmail: false };
  }

  /** From a hash of the token, never its claims: a forged `iss`/`sub` must not make a victim's key back off. */
  public throttleKeys(c: Credentials): readonly ThrottleKey[] {
    const token = this.tokenOf(c);
    if (token === null) {
      return [];
    }

    return [{ kind: 'account', value: `jwt:${sha256(`authn-jwt-throttle:${token}`).slice(0, 32)}` }];
  }

  public async verify(c: Credentials, ctx: AuthnContext): Promise<StrategyOutcome> {
    const token = this.tokenOf(c);
    if (token === null) {
      return { ok: false, reason: 'unsupported_credentials' };
    }

    try {
      // Checked here so the strategy fails closed whatever the jose version does with an invalid currentDate.
      const now = toEpochMs(ctx.now);
      if (now === undefined) {
        return { ok: false, reason: 'invalid_credentials' };
      }

      const iss = decodeJwt(token).iss;
      const issuer = typeof iss === 'string' ? this.issuers.get(iss) : undefined;
      if (!issuer) {
        return { ok: false, reason: 'invalid_credentials' };
      }
      // Client assertions belong to authn-keys; one must never pass as a bearer.
      const { typ } = decodeProtectedHeader(token);
      if (typeof typ === 'string' && sameTyp(typ, this.ClientAssertionTyp)) {
        return { ok: false, reason: 'invalid_credentials' };
      }

      const { payload } = await jwtVerify(token, (header) => issuer.keyFor(header, now), {
        issuer: issuer.issuer,
        audience: issuer.audience,
        algorithms: [...issuer.algorithms],
        clockTolerance: issuer.clockSkewSeconds,
        currentDate: new Date(now),
        requiredClaims: ['exp'],
      });

      const subject = Object.hasOwn(payload, issuer.subjectClaim) ? payload[issuer.subjectClaim] : undefined;
      if (typeof subject !== 'string' || subject.length === 0 || subject.length > MAX_SUBJECT) {
        return { ok: false, reason: 'invalid_credentials' };
      }

      // Never emailVerified: a bearer JWT must not link to an account by its email.
      const email = payload.email;
      const external: ExternalSubject = {
        provider: issuer.provider,
        subject,
        ...(typeof email === 'string' && email.length <= MAX_EMAIL ? { email } : {}),
        claims: payload,
      };
      return { ok: true, external, method: 'jwt' };
    } catch (err) {
      return { ok: false, reason: errorCode(err) === 'ERR_JWT_EXPIRED' ? 'expired' : 'invalid_credentials' };
    }
  }
}
