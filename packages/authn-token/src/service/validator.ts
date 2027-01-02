import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { AutoinjectService, Config } from '@spinajs/configuration';
import '../register-schema.js';
import { IdentityStatusCheck } from '@spinajs/authn';
import { ALL_CREDENTIALS_TAG, credentialTag, identityTag } from '@spinajs/authn/contracts';
import type { AuthnContext, AuthnFailure, Ceiling, IdentityRef, TokenRecord, TokenValidation } from '@spinajs/authn/contracts';
import { isValidField, tokenSecretField } from '@spinajs/authn/schemas';
import { CacheService, MemoryCacheStore } from '@spinajs/cache';
import { InvalidOption } from '@spinajs/exceptions';
import { isNonEmptyString, toEpochMs } from '@spinajs/util';

import { AccessTokenGenerationProvider } from '../generation.js';
import { TOKEN_KINDS } from '../models/AccessToken.js';
import type { AccessToken } from '../models/AccessToken.js';
import { storedScope } from '../scope.js';
import { TokenOwnerResolver } from './owner-resolver.js';
import { TokenProfilePolicy } from './profile-policy.js';
import { isTokenTenant } from './tenant.js';

/** The name under `cache.caches`. */
const CACHE = 'authn-token';

type ValidatedToken = Extract<TokenValidation, { ok: true }>;

interface CachedValidation {
  readonly validation: ValidatedToken;
  /** When the token, or the secret it was asked with, ends. */
  readonly expiresAt: number;
}

const fail = (reason: AuthnFailure): Extract<TokenValidation, { ok: false }> => ({ ok: false, reason });

/** False for a row that no create stores: edited by hand, it could widen what the token may do. */
function isWellFormed(token: AccessToken): boolean {
  const agent = token.Kind === 'agent';
  // An agent acts with its owner's roles narrowed by its scope, so its row pins neither roles nor a profile.
  const pinned = (token.Roles ?? []).some(isNonEmptyString) || !!token.Profile;
  // Read as no binding, a hand-written tenant would let the token act in every tenant.
  const bound: unknown = token.Tenant;
  return TOKEN_KINDS.includes(token.Kind) && storedScope(token.Scope, agent) !== null && !(agent && pinned) && (bound === undefined || bound === null || isTokenTenant(bound));
}

function rowRefusal(token: AccessToken, now: number): AuthnFailure | null {
  if (token.RevokedAt) {
    return 'revoked';
  }
  if (token.expiry() <= now) {
    return 'expired';
  }
  return isWellFormed(token) ? null : 'invalid_credentials';
}

/** Who a request with this token acts as, and how far. */
function validationOf(token: TokenRecord): ValidatedToken {
  const { owner, scope, roles, profile } = token;
  const limits: Pick<Ceiling, 'permissions' | 'resources'> = {
    ...(scope?.permissions !== undefined ? { permissions: scope.permissions } : {}),
    ...(scope?.resources !== undefined ? { resources: scope.resources } : {}),
  };
  if (token.kind === 'agent') {
    return {
      ok: true,
      identity: { type: 'agent', id: token.id },
      method: 'token',
      ceiling: { ...limits, reason: 'out_of_scope' },
      delegation: { onBehalfOf: owner, mode: 'inherit' },
      token,
    };
  }

  const ceiling: Ceiling = { ...(roles !== undefined ? { roles } : {}), ...limits };
  return {
    ok: true,
    identity: owner,
    method: 'token',
    ...(Object.keys(ceiling).length > 0 ? { ceiling } : {}),
    ...(profile !== undefined ? { profile } : {}),
    token,
  };
}

/** An agent token is found by its owner and by itself as an identity. */
const tagsOf = ({ token, identity }: ValidatedToken): string[] => [credentialTag('token', token.id), identityTag(token.owner), identityTag(identity)];

/**
 * Tells whether a secret is a token that may act now. An accepted one is answered from the cache `authn-token` for
 * `authn.token.cache.ttlSeconds`, under the hash of its secret, until one of its tags is invalidated.
 */
@PerChildInstance()
export class TokenValidator extends AsyncService {
  /** 0 turns the cache off. */
  @Config('authn.token.cache.ttlSeconds')
  protected CacheTtlSeconds: number;

  @Autoinject(CacheService)
  protected Caches: CacheService;

  @Autoinject(TokenOwnerResolver, { check: true })
  protected Owners: TokenOwnerResolver;

  @Autoinject(TokenProfilePolicy, { check: true })
  protected Profiles: TokenProfilePolicy;

  @Autoinject(IdentityStatusCheck)
  protected Status: IdentityStatusCheck;

  @AutoinjectService('authn.token.generation', AccessTokenGenerationProvider)
  protected Generator: AccessTokenGenerationProvider;

  /** Refuses a store outside this process: who writes to it could add a token that was never issued. */
  public async resolve(): Promise<void> {
    const { store } = this.Caches.settings(CACHE);
    if (store !== MemoryCacheStore.name) {
      throw new InvalidOption(`cache.caches.${CACHE}.store is '${store}': accepted tokens stay in the memory of the process, in a ${MemoryCacheStore.name}`);
    }
    await super.resolve();
  }

  public async validate(raw: string, ctx: AuthnContext): Promise<TokenValidation> {
    // Without a valid now no token could ever count as expired.
    const now = toEpochMs(ctx?.now);
    if (now === undefined || !isValidField(tokenSecretField, raw)) {
      return fail('invalid_credentials');
    }

    const hash = this.Generator.hash(raw);
    // Before the rows are read, or a revocation that overtakes the read would be lost.
    const cached = this.CacheTtlSeconds > 0 ? await this.Caches.cache(CACHE).lookup<CachedValidation>(hash, { ttl: this.CacheTtlSeconds * 1000, tags: [ALL_CREDENTIALS_TAG] }) : undefined;
    if (cached?.hit && cached.value.expiresAt > now) {
      return cached.value.validation;
    }

    const read = await this.fromRows(hash, now);
    if (typeof read === 'string') {
      return fail(read);
    }
    if (cached?.hit === false) {
      await cached.fill(read, tagsOf(read.validation));
    }
    return read.validation;
  }

  private async fromRows(hash: string, now: number): Promise<CachedValidation | AuthnFailure> {
    const found = await this.Owners.tokenByHash(hash);
    // Asked again after the query: the database may ignore case, and the previous secret counts only for a while.
    const secretEnd = found?.token.secretEndsAt(hash, now) ?? null;
    if (!found || secretEnd === null) {
      return 'invalid_credentials';
    }
    const { token, owner } = found;
    const refusal = rowRefusal(token, now);
    if (refusal) {
      return refusal;
    }
    if (owner === null || !(await this.ownerAllows(owner, token))) {
      return 'invalid_credentials';
    }
    return { validation: validationOf(token.toRecord(owner)), expiresAt: Math.min(token.expiry(), secretEnd) };
  }

  private async ownerAllows(owner: IdentityRef, token: AccessToken): Promise<boolean> {
    if ((await this.Status.ownerRefusal(owner)) !== null) {
      return false;
    }
    return !token.Profile || (await this.Profiles.allowedProfiles(owner)).includes(token.Profile);
  }
}
