import { Autoinject, PerChildInstance } from '@spinajs/di';
import { AutoinjectService, Config } from '@spinajs/configuration';
import '../register-schema.js';
import { IdentityStatusCheck } from '@spinajs/authn';
import type { AuthnContext, AuthnFailure, Ceiling, IdentityRef, TokenRecord, TokenValidation } from '@spinajs/authn/contracts';
import { isValidField, tokenSecretField } from '@spinajs/authn/schemas';
import { MessageBus } from '@spinajs/message-bus';
import { isNonEmptyString, toEpochMs } from '@spinajs/util';

import { AccessTokenGenerationProvider } from '../generation.js';
import { TOKEN_KINDS } from '../models/AccessToken.js';
import type { AccessToken } from '../models/AccessToken.js';
import { storedScope } from '../scope.js';
import { TokenValidationCache } from './cache.js';
import type { TokenCacheConfig, ValidatedToken } from './cache.js';
import { TokenOwnerResolver } from './owner-resolver.js';
import type { TokenWithOwner } from './owner-resolver.js';
import { TokenProfilePolicy } from './profile-policy.js';
import { isTokenTenant } from './tenant.js';

type Refusal = Extract<TokenValidation, { ok: false }>;

const fail = (reason: AuthnFailure): Refusal => ({ ok: false, reason });

/** The refusal of a stored token, named as the other token events name it. */
const refuse = (reason: AuthnFailure, { token, owner }: TokenWithOwner): Refusal => ({ ok: false, reason, audit: { ...(owner ? { identity: owner } : {}), data: { token: token.Uuid, kind: token.Kind } } });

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
function validationOf(token: TokenRecord, owner: IdentityRef): ValidatedToken {
  const { scope, roles, profile } = token;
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

/**
 * Tells whether a secret is a token that may act now. An accepted one is answered from memory for
 * `authn.token.cache.ttlSeconds`, until {@link forget} or a message on the {@link MessageBus} drops it.
 */
@PerChildInstance()
export class TokenValidator {
  @Config('authn.token.cache')
  protected CacheConfig: TokenCacheConfig;

  @Autoinject(MessageBus)
  protected Bus: MessageBus;

  @Autoinject(TokenOwnerResolver, { check: true })
  protected Owners: TokenOwnerResolver;

  @Autoinject(TokenProfilePolicy, { check: true })
  protected Profiles: TokenProfilePolicy;

  @Autoinject(IdentityStatusCheck)
  protected Status: IdentityStatusCheck;

  @AutoinjectService('authn.token.generation', AccessTokenGenerationProvider)
  protected Generator: AccessTokenGenerationProvider;

  private validations: TokenValidationCache | undefined;

  /** Built on first use, once the configuration and the bus are injected. */
  protected get cache(): TokenValidationCache {
    return (this.validations ??= new TokenValidationCache(this.CacheConfig, this.Bus));
  }

  public async validate(raw: string, ctx: AuthnContext): Promise<TokenValidation> {
    // Without a valid now no token could ever count as expired.
    const now = toEpochMs(ctx?.now);
    if (now === undefined || !isValidField(tokenSecretField, raw)) {
      return fail('invalid_credentials');
    }

    const hash = this.Generator.hash(raw);
    const cached = this.cache.get(hash, now);
    if (cached) {
      return cached;
    }
    const since = this.cache.mark();

    const found = await this.Owners.tokenByHash(hash);
    // Asked again after the query: the database may ignore case, and the previous secret counts only for a while.
    const secretEnd = found?.token.secretEndsAt(hash, now) ?? null;
    if (!found || secretEnd === null) {
      return fail('invalid_credentials');
    }
    const { token, owner } = found;
    const refusal = rowRefusal(token, now);
    if (refusal) {
      return refuse(refusal, found);
    }
    if (owner === null || !(await this.ownerAllows(owner, token))) {
      return refuse('invalid_credentials', found);
    }

    const validation = validationOf(token.toRecord(owner), owner);
    this.cache.set(hash, validation, Math.min(token.expiry(), secretEnd), since);
    return validation;
  }

  /** Drops the remembered validations with this tag. */
  public forget(tag: string): void {
    this.cache.evict([tag]);
  }

  /** Writes the last use into the remembered validation of token `id`, so the next request reads it. */
  public stamp(id: string, at: Date, ip: string | null): void {
    this.cache.stamp(id, at, ip);
  }

  private async ownerAllows(owner: IdentityRef, token: AccessToken): Promise<boolean> {
    if ((await this.Status.ownerRefusal(owner)) !== null) {
      return false;
    }
    return !token.Profile || (await this.Profiles.allowedProfiles(owner)).includes(token.Profile);
  }
}
