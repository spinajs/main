import { Autoinject, Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import '../register-schema.js';
import { AuthnAudit } from '@spinajs/authn/audit';
import type { AuthnEventBody } from '@spinajs/authn/audit';
import { ALL_CREDENTIALS_TAG, AuthnThrottle, KeyRegistry, KeyStore, credentialTag, identityTag, ipKey, ipv6PrefixOf, isPrincipalRef, principalKey } from '@spinajs/authn/contracts';
import type { AuthnContext, IdentityRef, KeyAlgorithm, KeyChallengeRequest, KeyChallengeResult, KeyMaterial, KeyOwner, KeyRecord, KeyRegisterResult, KeyRegistration, PrincipalRef } from '@spinajs/authn/contracts';
import { isValidField, kidField } from '@spinajs/authn/schemas';
import { _between, _contains, _is_string, _try_check_arg, isPlainObject, once } from '@spinajs/util';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import { CacheService, MemoryCacheStore } from '@spinajs/cache';
import type { Cache } from '@spinajs/cache';
import { Hooks } from '@spinajs/hooks';
import { hookFailure } from '@spinajs/authn/hooks';
import { KeyChallengeService } from '../challenge/service.js';
import { checkPublicJwk, thumbprint } from '../jwk/keys.js';
import '../hooks.js';
import { ceilingOf, isStorableCeiling } from './ceiling.js';
import { KEY_OWNER_TYPES } from './owner-types.js';

/** The name under `cache.caches`. */
const CACHE = 'authn-keys';
const MAX_OWNER_ID = 64;
const MAX_NAME = 128;
const MAX_CREATED_BY = 100;

type UserOwner = KeyOwner & { readonly type: 'user' };

const isUser = (owner: KeyOwner): owner is UserOwner => owner.type === 'user';

const nonEmpty = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

function ownerOf(v: unknown): KeyOwner {
  const o: Record<string, unknown> = isPlainObject(v) ? v : {};
  const [typeOk, type] = _try_check_arg(_is_string(_contains(KEY_OWNER_TYPES)))(o.type, 'owner.type');
  const [idOk, id] = _try_check_arg(_is_string(_between(1, MAX_OWNER_ID)))(o.id, 'owner.id');
  if (!typeOk || !idOk) {
    throw new InvalidArgument('a key owner is a user, a service or an agent with an id of 1-64 characters');
  }
  return Object.freeze({ type: type as KeyOwner['type'], id: id as string });
}

/** An actor that fits authn_key.created_by (varchar 100). */
function principalRefOf(v: unknown): PrincipalRef | null {
  if (!isPrincipalRef(v) || v.type === '' || v.id === '') {
    return null;
  }
  const ref = Object.freeze({ type: v.type, id: v.id });
  return principalKey(ref).length <= MAX_CREATED_BY ? ref : null;
}

/** Usable for verification: neither revoked nor expired at `now`, and created at a readable instant. */
export const isUsableKey = (key: KeyRecord, now: Date): boolean => !key.revokedAt && !Number.isNaN(key.createdAt.getTime()) && (!key.expiresAt || now.getTime() < key.expiresAt.getTime());

/** KeyRegistry over a KeyStore. {@link byId} answers from the cache `authn-keys` for `authn.keys.cache.ttlSeconds`. */
@Injectable(KeyRegistry)
export class DefaultKeyRegistry extends KeyRegistry {
  @Config('authn.keys.algorithms')
  protected Algorithms: readonly KeyAlgorithm[];

  /** 0 turns the cache off. */
  @Config('authn.keys.cache.ttlSeconds')
  protected CacheTtlSeconds: number;

  @Config('authn.throttle.ipv6Prefix')
  protected ThrottleIpv6Prefix: number | undefined;

  @Config('http.throttle.ipv6Prefix')
  protected HttpIpv6Prefix: number | undefined;

  @Autoinject(AuthnAudit)
  protected Audit: AuthnAudit;

  @Autoinject(KeyStore)
  protected Store: KeyStore;

  @Autoinject(KeyChallengeService)
  protected Challenges: KeyChallengeService;

  @Autoinject(AuthnThrottle)
  protected Throttle: AuthnThrottle;

  @Autoinject(CacheService)
  protected Caches: CacheService;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  /** Refuses a store outside this process: who writes to it could add a key that verifies. */
  private readonly keys = once((): Cache => {
    const { store } = this.Caches.settings(CACHE);
    if (store !== MemoryCacheStore.name) {
      throw new InvalidOption(`cache.caches.${CACHE}.store is '${store}': keys stay in the memory of the process, in a ${MemoryCacheStore.name}`);
    }
    return this.Caches.cache(CACHE);
  });

  protected publish(ctx: AuthnContext, e: AuthnEventBody): Promise<void> {
    return this.Audit.publishIn(ctx, e);
  }

  /** The new key's signature over a 'register' challenge issued to this user; the challenge is redeemed only after the signature holds. */
  protected async proofHolds(owner: UserOwner, key: KeyMaterial, proof: unknown): Promise<boolean> {
    return isPlainObject(proof) && this.Challenges.redeem({ purpose: 'register', owner }, key, proof.challengeId, proof.signature);
  }

  async register(reg: KeyRegistration, ctx: AuthnContext): Promise<KeyRegisterResult> {
    const r = reg as unknown as Record<string, unknown>;
    const owner = ownerOf(r.owner);
    const fail = async (code: 'invalid_key' | 'invalid_proof' | 'duplicate'): Promise<KeyRegisterResult> => {
      await this.publish(ctx, { type: 'key.register', outcome: 'failure', identity: owner, reason: code });
      return { ok: false, code };
    };

    const material = checkPublicJwk(r.jwk, this.Algorithms);
    const kid = r.kid === undefined && material ? thumbprint(material.jwk) : r.kid;
    const expiresAt = r.expiresAt;
    const badExpiry = expiresAt !== undefined && (!(expiresAt instanceof Date) || !(expiresAt.getTime() > ctx.now.getTime()));
    // Names reach admin terminals (authn:key-list): no control characters.
    const badName = r.name !== undefined && (!nonEmpty(r.name, MAX_NAME) || /[\u0000-\u001f\u007f-\u009f]/.test(r.name));
    // A copy through the stored form, so the memory store keeps what the ORM store would return.
    const scope = isStorableCeiling(r.scope) ? ceilingOf(JSON.parse(JSON.stringify(r.scope))) : undefined;
    const badScope = r.scope !== undefined && !scope;
    if (!material || !isValidField(kidField, kid) || badExpiry || badName || badScope) {
      return fail('invalid_key');
    }

    let createdBy: PrincipalRef | undefined;
    if (isUser(owner)) {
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
      ...(scope ? { scope } : {}),
      createdAt: ctx.now,
      ...(createdBy ? { createdBy } : {}),
      ...(expiresAt !== undefined ? { expiresAt: new Date(expiresAt.getTime()) } : {}),
    } as KeyRecord;
    return this.Hooks.run('authn.key.register', { reg, ctx }, () => this.insertKey(key, ctx), {
      mutable: [],
      onRefused: async (refusal): Promise<KeyRegisterResult> => {
        await this.publish(ctx, { type: 'key.register', outcome: 'failure', identity: owner, ...hookFailure(refusal) });
        return { ok: false, code: 'refused', refusal: refusal.code };
      },
    });
  }

  /** Stores the key the checks of register passed. */
  protected async insertKey(key: KeyRecord, ctx: AuthnContext): Promise<KeyRegisterResult> {
    const { owner, kid, createdBy } = key;
    const stored = await this.Store.insert(key);
    await this.Caches.apply([credentialTag('key', kid)]);
    if (stored === 'duplicate') {
      await this.publish(ctx, { type: 'key.register', outcome: 'failure', identity: owner, reason: 'duplicate' });
      return { ok: false, code: 'duplicate' };
    }
    await this.publish(ctx, { type: 'key.register', outcome: 'success', identity: owner, ...(createdBy ? { actor: createdBy } : {}), data: { kid, thumbprint: key.thumbprint, alg: key.alg } });
    return { ok: true, key };
  }

  async list(owner: IdentityRef): Promise<readonly KeyRecord[]> {
    return this.Store.listByOwner(owner);
  }

  async revoke(owner: IdentityRef, kid: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<boolean> {
    if (!isValidField(kidField, kid)) {
      return false;
    }
    const actor = opts?.actor ? { actor: opts.actor } : {};
    return this.Hooks.run('authn.key.revoke', { owner, kid, ...actor, ctx }, () => this.revokeKey(owner, kid, ctx, opts), {
      mutable: [],
      onRefused: async (refusal) => {
        const { reason, data } = hookFailure(refusal);
        await this.publish(ctx, { type: 'key.revoke', outcome: 'failure', identity: owner, ...actor, reason, data: { kid, ...data } });
        return false;
      },
    });
  }

  protected async revokeKey(owner: IdentityRef, kid: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<boolean> {
    const done = await this.revokeStored(owner, kid, ctx.now);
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

  private async revokeStored(owner: IdentityRef, kid: string, at: Date): Promise<'revoked' | 'already' | 'none'> {
    try {
      return await this.Store.revoke(owner, kid, at);
    } catch (err) {
      // The store may have written the revoke before it failed.
      await this.Caches.apply([credentialTag('key', kid)]);
      throw err;
    }
  }

  /** Drops the key here, then in the other processes once the revoke is committed; a revoke that rolls back tells nobody. */
  protected async changed(kid: string): Promise<void> {
    const tags = [credentialTag('key', kid)];
    const here = this.Caches.apply(tags);
    await this.Store.afterCommit(async () => {
      // Dropped again, because in a caller's transaction a read before the commit stored the old row. Not left to the
      // bus: it waits for its members first, and rejects once it is disposed. Side by side, because a slow store of
      // another cache must not keep the message from the other processes.
      await Promise.all([this.Caches.apply(tags), this.Caches.invalidate(tags)]);
    });
    await here;
  }

  async byId(kid: string): Promise<KeyRecord | null> {
    if (!isValidField(kidField, kid)) {
      return null;
    }
    if (this.CacheTtlSeconds === 0) {
      return this.Store.get(kid);
    }
    // Before the store is read, or a revoke that overtakes the read would be lost.
    const cached = await this.keys().lookup<KeyRecord>(kid, { ttl: this.CacheTtlSeconds * 1000, tags: [credentialTag('key', kid), ALL_CREDENTIALS_TAG] });
    if (cached.hit) {
      return cached.value;
    }
    const key = await this.Store.get(kid);
    if (key !== null) {
      await cached.fill(key, [identityTag(key.owner)]);
    }
    return key;
  }

  async touch(kid: string, at: Date): Promise<void> {
    try {
      await this.Store.touch(kid, at);
    } finally {
      // Not awaited: a shared store of another cache may be slow.
      void this.Caches.apply([credentialTag('key', kid)]);
    }
  }

  async challenge(req: KeyChallengeRequest, ctx: AuthnContext): Promise<KeyChallengeResult> {
    const r = req as unknown as Record<string, unknown>;
    if (r.purpose === 'register') {
      const owner = ownerOf(r.owner);
      if (!isUser(owner)) {
        throw new InvalidArgument('register challenges are issued to users; services and agents register without a proof');
      }
      return { ok: true, challenge: await this.Challenges.issue({ purpose: 'register', owner }, ctx.now) };
    }
    if (r.purpose !== 'login' || typeof r.kid !== 'string') {
      throw new InvalidArgument('a key challenge is { purpose: register, owner } or { purpose: login, kid }');
    }
    const ip = ipKey(ctx, ipv6PrefixOf(this.ThrottleIpv6Prefix, this.HttpIpv6Prefix));
    if (ip) {
      const t = await this.Throttle.attempt([ip], 'login', ctx);
      if (!t.allowed) {
        return { ok: false, retryAfterSeconds: t.retryAfterSeconds };
      }
    }
    return { ok: true, challenge: await this.Challenges.issue({ purpose: 'login', kid: r.kid }, ctx.now) };
  }
}
