import { createHash } from 'node:crypto';
import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import '../register-schema.js';
import { AuthnAudit } from '@spinajs/authn/audit';
// Registers the default CredentialChangeBus.
import '@spinajs/authn/bus';
import type { AuthnAuditor, AuthnEventBody } from '@spinajs/authn/audit';
import { AuthnThrottle, CredentialChangeBus, KeyRegistry, SecretStore, DEFAULT_IPV6_PREFIX, ipKey, ipv6PrefixOf } from '@spinajs/authn/contracts';
import type { AuthnContext, Ceiling, IdentityRef, KeyChallengeRequest, KeyChallengeResult, KeyMaterial, KeyOwner, KeyRecord, KeyRegisterResult, KeyRegistration, PrincipalRef } from '@spinajs/authn/contracts';
import { _between, _contains, _is_string, _try_check_arg, isPlainObject } from '@spinajs/util';
import { InvalidArgument, InvalidOption, UnexpectedServerError } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log';
import { Hooks } from '@spinajs/hooks';
import { hookRefusalOf, runHookedAction } from '@spinajs/authn/hooks';
import type { ActionName, InputOf, OutputOf, RunOptions } from '@spinajs/hooks';
import { challengeId, challengeSecretPurpose, isChallengeNonce, newChallengeRid, parseChallengeId, verifyChallengeSignature } from '../challenge/challenge.js';
import { checkPublicJwk, isValidKid, thumbprint } from '../jwk/keys.js';
import { DEFAULT_KEY_CACHE, keysOptionsOf } from '../options/options.js';
import type { KeyCacheOptions, KeysConfig, KeysOptions } from '../options/options.js';
import '../hooks.js';
import { CachedKeyStore } from './cache.js';
import { decodeCeiling, encodeCeiling, encodePrincipalRef, KeyStore } from './store.js';

const OWNER_TYPES: readonly string[] = ['user', 'service', 'agent'];
const MAX_OWNER_ID = 64;
const MAX_NAME = 128;
const TOUCH_INTERVAL_MS = 60_000;
const MAX_CREATED_BY = 100;
const MAX_KEY_CACHE_SECONDS = 300;
const CEILING_KEYS = ['roles', 'permissions', 'resources', 'expiresAt', 'reason'];

const nonEmpty = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

function ownerOf(v: unknown): KeyOwner {
  const o: Record<string, unknown> = isPlainObject(v) ? v : {};
  const [typeOk, type] = _try_check_arg(_is_string(_contains(OWNER_TYPES)))(o.type, 'owner.type');
  const [idOk, id] = _try_check_arg(_is_string(_between(1, MAX_OWNER_ID)))(o.id, 'owner.id');
  if (!typeOk || !idOk) {
    throw new InvalidArgument('a key owner is a user, a service or an agent with an id of 1-64 characters');
  }
  return Object.freeze({ type: type as KeyOwner['type'], id: id as string });
}

/** An actor that fits authn_key.created_by (varchar 100). */
function principalRefOf(v: unknown): PrincipalRef | null {
  const o: Record<string, unknown> = isPlainObject(v) ? v : {};
  const [typeOk, type] = _try_check_arg(_is_string(_between(1, MAX_CREATED_BY)))(o.type, 'actor.type');
  const [idOk, id] = _try_check_arg(_is_string(_between(1, MAX_CREATED_BY)))(o.id, 'actor.id');
  if (!typeOk || !idOk) {
    return null;
  }
  const ref = Object.freeze({ type: type as string, id: id as string });
  return encodePrincipalRef(ref).length <= MAX_CREATED_BY ? ref : null;
}

const strings = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** The Ceiling shape (design §5), so a malformed scope never reaches storage. */
function isCeiling(v: unknown): v is Ceiling {
  if (!isPlainObject(v) || Object.keys(v).some((k) => !CEILING_KEYS.includes(k))) {
    return false;
  }
  const resources = v.resources;
  return (v.roles === undefined || strings(v.roles)) && (v.permissions === undefined || strings(v.permissions)) && (resources === undefined || (Array.isArray(resources) && resources.every((r) => isPlainObject(r) && typeof r.type === 'string' && (r.id === undefined || typeof r.id === 'string')))) && (v.expiresAt === undefined || (v.expiresAt instanceof Date && !Number.isNaN(v.expiresAt.getTime()))) && (v.reason === undefined || typeof v.reason === 'string');
}

/** Usable for verification: neither revoked nor expired at `now`, and created at a readable instant. */
export const isUsableKey = (key: KeyRecord, now: Date): boolean => !key.revokedAt && !Number.isNaN(key.createdAt.getTime()) && (!key.expiresAt || now.getTime() < key.expiresAt.getTime());

/**
 * A login challenge is stored for the key it names; a name that is not a kid still gets a challenge of the same shape
 * (A02), stored under a digest so anonymous input never becomes a long identity id.
 */
export const loginChallengeIdentity = (kid: string): IdentityRef => ({ type: 'key', id: isValidKid(kid) ? kid : createHash('sha256').update(kid, 'utf8').digest('hex') });

/** A test seam for building the registry with `new`: each field replaces what DI injects. */
export interface DefaultKeyRegistryDeps {
  readonly store?: KeyStore;
  readonly secrets?: SecretStore;
  readonly throttle?: AuthnThrottle;
  /** Published to instead of the container's AuthnAudit. */
  readonly audit?: AuthnAuditor;
  /** Complete options that bypass the configuration. */
  readonly options?: KeysOptions;
  /** Otherwise `authn.throttle.ipv6Prefix`, else `http.throttle.ipv6Prefix`; default 64. */
  readonly ipv6Prefix?: number;
  /** Told about revoked keys, and evicts the key cache; otherwise the registered CredentialChangeBus. */
  readonly bus?: CredentialChangeBus;
  /** Otherwise the registered Hooks; built with `new` and without it, no action hooks run. */
  readonly hooks?: Hooks;
}

/**
 * KeyRegistry over a KeyStore, challenges in SecretStore (lane notes D7, D12). The store is wrapped in a
 * {@link CachedKeyStore} unless `authn.keys.cache.ttlSeconds` is 0.
 */
@Injectable(KeyRegistry)
export class DefaultKeyRegistry extends KeyRegistry {
  @Config('authn.keys')
  protected KeysConfig: KeysConfig;

  @Config('authn.throttle.ipv6Prefix')
  protected ThrottleIpv6Prefix: unknown;

  @Config('http.throttle.ipv6Prefix')
  protected HttpIpv6Prefix: unknown;

  @Autoinject(AuthnAudit)
  protected Audit: AuthnAudit;

  @Autoinject(KeyStore)
  protected Store: KeyStore;

  @Autoinject(SecretStore)
  protected Secrets: SecretStore;

  @Autoinject(AuthnThrottle)
  protected Throttle: AuthnThrottle;

  @Autoinject(CredentialChangeBus, { optional: true })
  protected Bus: CredentialChangeBus | undefined;

  @Logger('authn-keys')
  protected Log: Log;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  private cached: { readonly inner: KeyStore; readonly store: KeyStore } | undefined;

  private readonly stamped = new Map<string, number>();

  /** Kids whose last stamp is remembered; past this the least recently stamped is forgotten and costs one extra write. */
  protected readonly maxStamped: number = 10_000;

  constructor(protected readonly Deps?: DefaultKeyRegistryDeps) {
    super();
  }

  protected get store(): KeyStore {
    const inner = this.Deps?.store ?? this.Store;
    if (this.cached?.inner !== inner) {
      const cache = this.boundedCacheOptions(this.options.cache ?? DEFAULT_KEY_CACHE);
      this.cached = { inner, store: cache.ttlSeconds > 0 ? new CachedKeyStore(inner, cache, this.bus) : inner };
    }
    return this.cached.store;
  }

  /** The cache lifetime bounds every revocation another process missed: at most MAX_KEY_CACHE_SECONDS. */
  private boundedCacheOptions(cache: KeyCacheOptions): KeyCacheOptions {
    if (!(Number.isInteger(cache.ttlSeconds) && cache.ttlSeconds > MAX_KEY_CACHE_SECONDS)) return cache;
    this.Log.warn({ configured: cache.ttlSeconds, max: MAX_KEY_CACHE_SECONDS }, 'authn.keys.cache.ttlSeconds ${configured} is above ${max}; ${max} is used');
    return { ...cache, ttlSeconds: MAX_KEY_CACHE_SECONDS };
  }

  protected get bus(): CredentialChangeBus | undefined {
    return this.Deps?.bus ?? this.Bus;
  }

  protected get secrets(): SecretStore {
    return this.Deps?.secrets ?? this.Secrets;
  }

  protected get throttle(): AuthnThrottle {
    return this.Deps?.throttle ?? this.Throttle;
  }

  protected get options(): KeysOptions {
    return keysOptionsOf(this.Deps?.options ?? this.KeysConfig);
  }

  /** Hooks get copies of `input` and of the result. */
  protected runHooked<A extends ActionName>(action: A, input: InputOf<A>, impl: (input: InputOf<A>) => Promise<OutputOf<A>>, opts: RunOptions<A>): Promise<OutputOf<A>> {
    // Built with `new` and without deps.hooks, nothing injects Hooks.
    const hooks = this.Deps?.hooks ?? this.Hooks;
    return hooks ? runHookedAction(hooks, action, input, impl, opts) : impl(input);
  }

  protected publish(ctx: AuthnContext, e: AuthnEventBody): Promise<void> {
    return (this.Deps?.audit ?? this.Audit).publishIn(ctx, e);
  }

  /** The new key's signature over a 'register' challenge issued to this user; the challenge is redeemed only after the signature holds. */
  protected async proofHolds(owner: KeyOwner, key: KeyMaterial, proof: unknown): Promise<boolean> {
    if (!isPlainObject(proof)) {
      return false;
    }
    const parsed = parseChallengeId(proof.challengeId);
    const audience = this.options.challenge.audience;
    if (!parsed || audience === null || !verifyChallengeSignature(key, parsed.nonce, 'register', audience, proof.signature)) {
      return false;
    }
    return this.secrets.redeem({ type: 'user', id: owner.id }, challengeSecretPurpose(parsed.rid), parsed.nonce);
  }

  async register(reg: KeyRegistration, ctx: AuthnContext): Promise<KeyRegisterResult> {
    const r = reg as unknown as Record<string, unknown>;
    const owner = ownerOf(r.owner);
    const fail = async (code: 'invalid_key' | 'invalid_proof' | 'duplicate'): Promise<KeyRegisterResult> => {
      await this.publish(ctx, { type: 'key.register', outcome: 'failure', identity: owner, reason: code });
      return { ok: false, code };
    };

    const material = checkPublicJwk(r.jwk, this.options.algorithms);
    const kid = r.kid === undefined && material ? thumbprint(material.jwk) : r.kid;
    const expiresAt = r.expiresAt;
    const badExpiry = expiresAt !== undefined && (!(expiresAt instanceof Date) || !(expiresAt.getTime() > ctx.now.getTime()));
    // Names reach admin terminals (authn:key-list): no control characters.
    const badName = r.name !== undefined && (!nonEmpty(r.name, MAX_NAME) || /[\u0000-\u001f\u007f-\u009f]/.test(r.name));
    const badScope = r.scope !== undefined && !isCeiling(r.scope);
    if (!material || !isValidKid(kid) || badExpiry || badName || badScope) {
      return fail('invalid_key');
    }

    let createdBy: PrincipalRef | undefined;
    if (owner.type === 'user') {
      if (!(await this.proofHolds(owner, material, r.proof))) {
        return fail('invalid_proof');
      }
    } else {
      const actor = principalRefOf(r.actor);
      if (!actor) {
        throw new InvalidArgument('a service or agent key is registered by an actor (admin route or CLI)');
      }
      createdBy = actor;
    }

    // Built before the hooks run: the stored key never reads what a hook was handed.
    const key = {
      ...material,
      kid,
      owner,
      thumbprint: thumbprint(material.jwk),
      ...(r.name !== undefined ? { name: r.name as string } : {}),
      // A copy through the stored form, so the memory store keeps what the ORM store would return.
      ...(r.scope !== undefined ? { scope: decodeCeiling(encodeCeiling(r.scope as Ceiling)) } : {}),
      createdAt: ctx.now,
      ...(createdBy ? { createdBy } : {}),
      ...(expiresAt !== undefined ? { expiresAt: new Date(expiresAt.getTime()) } : {}),
    } as KeyRecord;
    try {
      return await this.runHooked('authn.key.register', { reg, ctx }, () => this.insertKey(key, ctx), { mutable: [] });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.key.register');
      if (!refusal) throw err;
      await this.publish(ctx, { type: 'key.register', outcome: 'failure', identity: owner, reason: refusal.reason });
      return { ok: false, code: 'refused', refusal: refusal.code };
    }
  }

  /** Stores the key the checks of register passed. */
  protected async insertKey(key: KeyRecord, ctx: AuthnContext): Promise<KeyRegisterResult> {
    const { owner, kid, createdBy } = key;
    if ((await this.store.insert(key)) === 'duplicate') {
      await this.publish(ctx, { type: 'key.register', outcome: 'failure', identity: owner, reason: 'duplicate' });
      return { ok: false, code: 'duplicate' };
    }
    const stored = (await this.store.get(kid)) ?? key;
    await this.publish(ctx, { type: 'key.register', outcome: 'success', identity: owner, ...(createdBy ? { actor: createdBy } : {}), data: { kid, thumbprint: stored.thumbprint, alg: stored.alg } });
    return { ok: true, key: stored };
  }

  async list(owner: IdentityRef): Promise<readonly KeyRecord[]> {
    return this.store.listByOwner(owner);
  }

  async revoke(owner: IdentityRef, kid: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<boolean> {
    if (!isValidKid(kid)) {
      return false;
    }
    const actor = opts?.actor ? { actor: opts.actor } : {};
    try {
      return await this.runHooked('authn.key.revoke', { owner, kid, ...actor, ctx }, () => this.revokeKey(owner, kid, ctx, opts), { mutable: [] });
    } catch (err) {
      const refusal = hookRefusalOf(err, 'authn.key.revoke');
      if (!refusal) throw err;
      await this.publish(ctx, { type: 'key.revoke', outcome: 'failure', identity: owner, ...actor, reason: refusal.reason, data: { kid } });
      return false;
    }
  }

  protected async revokeKey(owner: IdentityRef, kid: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<boolean> {
    const done = await this.store.revoke(owner, kid, ctx.now);
    if (done === 'none') {
      return false;
    }
    await this.changed(kid);
    if (done === 'already') {
      return true;
    }
    await this.publish(ctx, { type: 'key.revoke', outcome: 'success', identity: owner, ...(opts?.actor ? { actor: opts.actor } : {}), data: { kid } });
    return true;
  }

  /** Tells the other caches once the revoke is committed; a revoke that rolls back tells nobody. */
  protected changed(kid: string): Promise<void> {
    return this.store.afterCommit(async () => {
      try {
        await this.bus?.publish({ kind: 'key', id: kid });
      } catch (err) {
        this.Log.error({ error: err, kid }, 'Could not publish the revoke of key ${kid}');
      }
    });
  }

  async byId(kid: string): Promise<KeyRecord | null> {
    return isValidKid(kid) ? this.store.get(kid) : null;
  }

  /** Stamps last_used_at after a successful verification, at most once a minute per key so busy clients write little. */
  async touch(kid: string, at: Date): Promise<void> {
    const last = this.stamped.get(kid);
    if (last !== undefined && at.getTime() - last < TOUCH_INTERVAL_MS && at.getTime() >= last) {
      return;
    }
    this.stamped.delete(kid);
    if (this.stamped.size >= this.maxStamped) {
      this.stamped.delete(this.stamped.keys().next().value!);
    }
    this.stamped.set(kid, at.getTime());
    await this.store.touch(kid, at);
  }

  async challenge(req: KeyChallengeRequest, ctx: AuthnContext): Promise<KeyChallengeResult> {
    const r = req as unknown as Record<string, unknown>;
    let identity: IdentityRef;
    if (r.purpose === 'register') {
      const owner = ownerOf(r.owner);
      if (owner.type !== 'user') {
        throw new InvalidArgument('register challenges are issued to users; services and agents register without a proof');
      }
      identity = owner;
    } else if (r.purpose === 'login' && typeof r.kid === 'string') {
      const ip = ipKey(ctx, this.Deps ? (this.Deps.ipv6Prefix ?? DEFAULT_IPV6_PREFIX) : ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix));
      if (ip) {
        const t = await this.throttle.attempt([ip], 'login', ctx);
        if (!t.allowed) {
          return { ok: false, retryAfterSeconds: t.retryAfterSeconds };
        }
      }
      identity = loginChallengeIdentity(r.kid);
    } else {
      throw new InvalidArgument('a key challenge is { purpose: register, owner } or { purpose: login, kid }');
    }
    const { ttlSeconds: ttl, audience } = this.options.challenge;
    if (audience === null) {
      throw new InvalidOption('authn.keys.challenge.audience (or authn.keys.assertion.audience) must be set to issue key challenges');
    }
    const rid = newChallengeRid();
    const nonce = await this.secrets.issue(identity, challengeSecretPurpose(rid), ttl);
    if (!isChallengeNonce(nonce)) {
      throw new UnexpectedServerError('the SecretStore must issue base64url secrets of at least 128 bits for key challenges');
    }
    return { ok: true, challenge: Object.freeze({ id: challengeId(rid, nonce), nonce, expiresAt: new Date(ctx.now.getTime() + ttl * 1000) }) };
  }
}
