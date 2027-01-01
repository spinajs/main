import { Autoinject, Injectable } from '@spinajs/di';
import { AutoinjectService, Config } from '@spinajs/configuration';
import '../register-schema.js';
import { IdentityStatusCheck } from '@spinajs/authn';
import { AuthnAudit } from '@spinajs/authn/audit';
import { errorClassOf, InvalidArgument, InvalidOperation, UnexpectedServerError } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log-common';
import { MessageBus } from '@spinajs/message-bus';
import { Hooks } from '@spinajs/hooks';
import { hookRefusalOf, runHookedAction } from '@spinajs/authn/hooks';
import type { ActionName } from '@spinajs/hooks';
import { Orm, modelDriver } from '@spinajs/orm';
import { _between, _check_arg, _finite, _gte, _integer, _is_number, _try_check_arg, isNonEmptyString, isPlainObject, toEpochMs } from '@spinajs/util';
import { ALL_CREDENTIALS_TAG, TokenService, credentialTag, identityTag } from '@spinajs/authn/contracts';
import { isValidField, tokenIdField, tokenSecretField } from '@spinajs/authn/schemas';
import type { AuthnContext, AuthnFailure, Ceiling, IdentityRef, PrincipalRef, TokenCreateOptions, TokenCreateResult, TokenRecord, TokenRotateResult, TokenUpdate, TokenUpdateResult, TokenValidation } from '@spinajs/authn/contracts';
import { DateTime } from 'luxon';

import { AccessTokenGenerationProvider } from '../generation.js';
import '../hooks.js';
import { MAX_TOKEN_LENGTH } from '../generator.js';
import { AccessToken, TOKEN_KINDS } from '../models/AccessToken.js';
import { storedScope } from '../scope.js';
import { TokenValidationCache } from './cache.js';
import type { TokenCacheConfig, ValidatedToken } from './cache.js';
import { INVALID_SCOPE, TokenLimits } from './limits.js';
import type { AskedChange, AskedToken } from './limits.js';
import { TokenOwnerResolver } from './owner-resolver.js';
import { TokenProfilePolicy } from './profile-policy.js';
import { ambientTenant, isTokenTenant } from './tenant.js';

/** Width of the `LastUsedIp` column. */
const MAX_IP_LENGTH = 64;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
/** The longest grace a rotation may leave the old secret: seven days. */
const MAX_GRACE_SECONDS = 604_800;

type Failure = Extract<TokenValidation, { ok: false }>;

const NOT_FOUND = Object.freeze({ ok: false, reason: 'not_found' } as const);
const fail = (reason: AuthnFailure): Failure => ({ ok: false, reason });

/** NaN for anything but a valid Date. */
const instant = (v: unknown): number => toEpochMs(v) ?? Number.NaN;

/** The columns an update writes and the names of the fields it changes. */
function updateValues({ name, roles, expiresAt }: AskedChange): { values: Partial<AccessToken>; fields: string[] } {
  const values: Partial<AccessToken> = {
    ...(name !== undefined ? { Name: name } : {}),
    ...(roles ? { Roles: roles } : {}),
    ...(expiresAt !== undefined ? { ExpiresAt: DateTime.fromMillis(expiresAt) } : {}),
  };
  const fields = [name !== undefined && 'name', roles && 'roles', expiresAt !== undefined && 'expiresAt'].filter((f): f is string => typeof f === 'string');
  return { values, fields };
}

/**
 * `TokenService` over `rbac_access_tokens`. Owners map to `user_id` through {@link TokenOwnerResolver};
 * owner status comes from {@link IdentityStatusCheck}. A successful validate is served from memory for
 * `authn.token.cache.ttlSeconds`; revocations, rotations and updates evict it and go out on the {@link MessageBus}.
 */
@Injectable(TokenService)
export class DbTokenService extends TokenService {
  /** Never read: injecting it resolves the Orm, which binds `AccessToken`, before the first query. */
  @Autoinject(Orm)
  protected Orm: Orm;

  @Config('authn.token.prefix')
  protected Prefix: string;

  @Config('authn.token.length')
  protected Length: number;

  @Config('authn.token.cache')
  protected CacheConfig: TokenCacheConfig;

  @Logger('authn-token')
  protected Log: Log;

  @Autoinject(AuthnAudit)
  protected Audit: AuthnAudit;

  @Autoinject(TokenOwnerResolver, { check: true })
  protected Owners: TokenOwnerResolver;

  @Autoinject(TokenProfilePolicy, { check: true })
  protected Profiles: TokenProfilePolicy;

  @Autoinject(IdentityStatusCheck)
  protected Status: IdentityStatusCheck;

  @Autoinject(TokenLimits)
  protected Limits: TokenLimits;

  @Autoinject(MessageBus)
  protected Bus: MessageBus;

  private validations: TokenValidationCache | undefined;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  @AutoinjectService('authn.token.generation', AccessTokenGenerationProvider)
  protected Generator: AccessTokenGenerationProvider;

  /** Built on first use, once the configuration and the bus are injected. */
  protected get cache(): TokenValidationCache {
    return (this.validations ??= new TokenValidationCache(this.CacheConfig, this.Bus));
  }

  public async create(owner: IdentityRef, opts: TokenCreateOptions, ctx: AuthnContext): Promise<TokenCreateResult> {
    const now = this.nowOf(ctx);
    const profile: unknown = isPlainObject(opts) ? opts.profile : undefined;
    if (profile !== undefined && !(isNonEmptyString(profile) && (await this.profileAllowed(owner, profile)))) {
      return INVALID_SCOPE;
    }
    // Parsed before the hooks run, so a hook that changes opts in place cannot move the limits it is held to.
    const asked = this.Limits.asked(opts, profile);
    try {
      return await runHookedAction(this.Hooks, 'authn.token.create', { owner, opts, ctx }, (input) => this.createChecked(owner, input.opts, ctx, now, asked), {
        mutable: ['opts'],
        output: (r) => (r.ok ? { ok: true as const, token: r.token } : r),
      });
    } catch (err) {
      await this.publishRefusal(err, 'authn.token.create', ctx, 'token.create', owner);
      throw err;
    }
  }

  /** Every check of create on `opts`, which hooks may have changed, then the insert. */
  protected async createChecked(owner: IdentityRef, opts: TokenCreateOptions, ctx: AuthnContext, now: number, asked: AskedToken): Promise<TokenCreateResult> {
    const granted = this.Limits.granted(opts, asked, now);
    if (!granted.ok) {
      return granted;
    }
    const { name, kind, roles, scope, expiresAt } = granted;
    const rowId = await this.Owners.rowIdOf(owner);
    if (rowId === null) {
      throw new InvalidOperation(`Token owner ${String(owner?.type)}:${String(owner?.id)} is unknown to ${this.Owners.constructor.name}`);
    }

    if (roles !== undefined && !(await this.Limits.ownerHolds(owner, roles))) {
      return INVALID_SCOPE;
    }

    const generated = await this.Generator.generate();
    this.checkGenerated(generated?.Plaintext);

    const tenant = ambientTenant();
    const token = new AccessToken({
      Name: name,
      Token: generated.Hash,
      Roles: roles ?? [],
      Kind: kind,
      ExpiresAt: DateTime.fromMillis(expiresAt),
      CreatedAt: DateTime.fromMillis(now),
      user_id: rowId,
      ...(asked.profile !== undefined ? { Profile: asked.profile } : {}),
      ...(scope !== undefined ? { Scope: scope } : {}),
      ...(tenant !== undefined ? { Tenant: tenant } : {}),
    });
    await token.insert();

    const record = token.toRecord(owner);
    await this.announceCreated(ctx, now, owner, record);

    return { ok: true, plaintext: generated.Plaintext, token: record };
  }

  /**
   * Publishes `token.create`. When a blocking listener stops it, the row is revoked before the failure goes on: nobody
   * received the plaintext, and no live token outlives a creation that could not be recorded.
   */
  protected async announceCreated(ctx: AuthnContext, now: number, owner: IdentityRef, record: TokenRecord): Promise<void> {
    const data = { token: record.id, kind: record.kind };
    try {
      await this.publish(ctx, now, 'token.create', owner, data);
    } catch (err) {
      // A failed revocation must not replace the 503: no client holds the token, which lives until it expires.
      await this.revokeRow(record.id, now).catch((revokeErr: unknown) =>
        this.Log.warn({ token: record.id, errorClass: errorClassOf(revokeErr) }, 'authn-token: token ${token}, whose token.create was stopped, could not be revoked (${errorClass})'),
      );
      // A failure event is never stopped.
      await this.Audit.publishIn({ ...ctx, now: new Date(now) }, { type: 'token.create', outcome: 'failure', reason: 'listener_failed', identity: { type: owner.type, id: owner.id }, data });
      throw err;
    }
  }

  public async list(owner: IdentityRef): Promise<readonly TokenRecord[]> {
    const rowId = await this.Owners.rowIdOf(owner);
    if (rowId === null) {
      return [];
    }

    const rows = await AccessToken.query().live().ofOwner(rowId).inTenant(ambientTenant());
    return rows.map((t) => t.toRecord(owner));
  }

  public async revoke(owner: IdentityRef, id: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<boolean> {
    if (!isValidField(tokenIdField, id)) {
      return false;
    }
    const actor = opts?.actor ? { actor: opts.actor } : {};
    try {
      return await runHookedAction(this.Hooks, 'authn.token.revoke', { owner, id, ...actor, ctx }, () => this.revokeOwn(owner, id, ctx, opts?.actor), { mutable: [] });
    } catch (err) {
      await this.publishRefusal(err, 'authn.token.revoke', ctx, 'token.revoke', owner, opts?.actor, { token: id });
      throw err;
    }
  }

  protected async revokeOwn(owner: IdentityRef, id: string, ctx: AuthnContext, actor?: PrincipalRef): Promise<boolean> {
    const now = this.nowOf(ctx);
    const token = await this.liveToken(owner, id);
    if (!token || !(await this.revokeRow(token.Uuid, now))) {
      return false;
    }

    await this.tokenChanged(ctx, now, 'token.revoke', owner, token, { actor });
    return true;
  }

  public async rotate(owner: IdentityRef, id: string, ctx: AuthnContext, opts?: { readonly graceSeconds?: number }): Promise<TokenRotateResult> {
    const now = this.nowOf(ctx);
    const graceSeconds = opts?.graceSeconds === undefined ? 0 : opts.graceSeconds;
    _check_arg(_is_number(_integer(), _between(0, MAX_GRACE_SECONDS, new InvalidArgument(`graceSeconds must be a whole number of seconds from 0 to ${MAX_GRACE_SECONDS}`))))(graceSeconds, 'graceSeconds');

    try {
      return await runHookedAction(this.Hooks, 'authn.token.rotate', { owner, id, ...(opts ? { opts } : {}), ctx }, () => this.rotateNow(owner, id, ctx, now, graceSeconds), {
        mutable: [],
        output: (r) => (r.ok ? { ok: true as const, token: r.token } : r),
      });
    } catch (err) {
      await this.publishRefusal(err, 'authn.token.rotate', ctx, 'token.rotate', owner, undefined, { token: id });
      throw err;
    }
  }

  protected async rotateNow(owner: IdentityRef, id: string, ctx: AuthnContext, now: number, graceSeconds: number): Promise<TokenRotateResult> {
    const token = await this.liveToken(owner, id);
    if (!token || token.expiry() <= now) {
      return NOT_FOUND;
    }

    const generated = await this.Generator.generate();
    this.checkGenerated(generated?.Plaintext);

    const grace = graceSeconds > 0;
    const values = {
      Token: generated.Hash,
      PreviousToken: grace ? token.Token : null,
      PreviousValidUntil: grace ? DateTime.fromMillis(now + graceSeconds * 1000) : null,
    };
    // Conditional on the stored hash, so of two racing rotations only one wins and no caller holds a secret that is already dead.
    const result = await AccessToken.update(values)
      .live()
      .where('Id', token.Id)
      .where('Token', token.Token);
    if (this.affected(result) === 0) {
      return NOT_FOUND;
    }

    await this.tokenChanged(ctx, now, 'token.rotate', owner, token, { data: { graceSeconds } });
    return { ok: true, plaintext: generated.Plaintext, token: token.toRecord(owner) };
  }

  public async update(owner: IdentityRef, id: string, change: TokenUpdate, ctx: AuthnContext): Promise<TokenUpdateResult> {
    try {
      // The narrowing check runs inside, on what the hooks left.
      return await runHookedAction(this.Hooks, 'authn.token.update', { owner, id, opts: change, ctx }, (input) => this.updateNow(owner, id, input.opts, ctx), { mutable: ['opts'] });
    } catch (err) {
      await this.publishRefusal(err, 'authn.token.update', ctx, 'token.update', owner, undefined, { token: id });
      throw err;
    }
  }

  protected async updateNow(owner: IdentityRef, id: string, change: TokenUpdate, ctx: AuthnContext): Promise<TokenUpdateResult> {
    const now = this.nowOf(ctx);
    const asked = this.Limits.askedChange(change);

    const token = await this.liveToken(owner, id);
    if (!token) {
      return NOT_FOUND;
    }
    const refusal = await this.Limits.changeRefusal(owner, token, asked, now);
    if (refusal) {
      return refusal;
    }

    const { values, fields } = updateValues(asked);
    if (fields.length === 0) {
      return { ok: true, token: token.toRecord(owner) };
    }
    const result = await AccessToken.update(values).live().where('Id', token.Id);
    if (this.affected(result) === 0) {
      return NOT_FOUND;
    }
    Object.assign(token, values);

    await this.tokenChanged(ctx, now, 'token.update', owner, token, { data: { fields } });
    return { ok: true, token: token.toRecord(owner) };
  }

  public async revokeById(id: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<boolean> {
    const now = this.nowOf(ctx);
    if (!isValidField(tokenIdField, id)) {
      return false;
    }

    const token = await AccessToken.query().live().where('Uuid', id).first();
    if (!token || !(await this.revokeRow(token.Uuid, now))) {
      return false;
    }
    await this.changed(credentialTag('token', token.Uuid));

    // The owner only names the event's identity; a failing lookup must not undo or hide the revocation.
    let owner: IdentityRef | null = null;
    try {
      owner = await this.Owners.refOf(token.user_id);
    } catch (err) {
      this.Log.error({ error: err, tokenUuid: token.Uuid }, 'Owner lookup failed for revoked token ${tokenUuid}; publishing token.revoke without an identity');
    }

    await this.publish(ctx, now, 'token.revoke', owner, { token: token.Uuid, kind: token.Kind }, opts?.actor);
    return true;
  }

  /** A row without an expiry never validates, so it goes too. */
  public async deleteExpired(now: Date): Promise<number> {
    const at = instant(now);
    if (!Number.isFinite(at)) {
      throw new InvalidOperation('now must be a valid Date');
    }
    return this.affected(await AccessToken.destroy().dueForDeletion(new Date(at)));
  }

  public async revokeAllFor(owner: IdentityRef, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<number> {
    const now = this.nowOf(ctx);
    const rowId = await this.Owners.rowIdOf(owner);
    if (rowId === null) {
      return 0;
    }

    // Agent tokens acting for the owner carry the owner's user_id, so they are included.
    const count = this.affected(await this.revocation(now).ofOwner(rowId));
    if (count > 0) {
      await this.changed(identityTag(owner));
    }

    await this.publish(ctx, now, 'token.revoke', owner, { count }, opts?.actor);
    return count;
  }

  public async revokeTenant(tenant: string, ctx: AuthnContext, opts?: { readonly actor?: PrincipalRef }): Promise<number> {
    if (tenant === '*' || !isTokenTenant(tenant)) {
      throw new InvalidArgument(`authn-token: ${JSON.stringify(tenant)} is not a tenant id; the tokens bound across all tenants are not revoked by tenant`);
    }
    const now = this.nowOf(ctx);
    // Not inTenant(), which adds no condition for an absent tenant.
    const count = this.affected(await this.revocation(now).where('Tenant', tenant));
    if (count > 0) {
      // The cache evicts by token id or owner, and a tenant's tokens span owners.
      await this.changed(ALL_CREDENTIALS_TAG);
    }

    await this.publish(ctx, now, 'token.revoke', null, { tenant, count }, opts?.actor);
    return count;
  }

  /** A credential's holder revoking it is never refused: its hooks only observe. */
  public async revokeByPlaintext(raw: string, ctx: AuthnContext): Promise<boolean> {
    return runHookedAction(this.Hooks, 'authn.token.selfRevoke', { ctx }, () => this.revokeByPlaintextNow(raw, ctx), { mutable: [], refusable: false });
  }

  protected async revokeByPlaintextNow(raw: string, ctx: AuthnContext): Promise<boolean> {
    const now = this.nowOf(ctx);
    if (!isValidField(tokenSecretField, raw)) {
      return false;
    }

    const hash = this.Generator.hash(raw);
    const found = await this.Owners.tokenByHash(hash);
    if (!found) {
      return false;
    }
    const { token, owner } = found;
    if (token.secretEndsAt(hash, now) === null || !(await this.revokeRow(token.Uuid, now))) {
      return false;
    }
    await this.tokenChanged(ctx, now, 'token.revoke', owner, token, { reason: 'self' });
    return true;
  }

  public async validate(raw: string, ctx: AuthnContext): Promise<TokenValidation> {
    // Without a valid now no token could ever count as expired.
    const now = instant(ctx?.now);
    if (!Number.isFinite(now) || !isValidField(tokenSecretField, raw)) {
      return fail('invalid_credentials');
    }

    const hash = this.Generator.hash(raw);
    const cached = this.cache.get(hash, now);
    if (cached) {
      return cached;
    }
    const since = this.cache.mark();

    const found = await this.Owners.tokenByHash(hash);
    if (!found) {
      return fail('invalid_credentials');
    }
    const { token, owner } = found;
    const secretEnd = token.secretEndsAt(hash, now);
    if (secretEnd === null) {
      return fail('invalid_credentials');
    }
    if (token.RevokedAt) {
      return fail('revoked');
    }

    const expiresAt = token.expiry();
    if (expiresAt <= now) {
      return fail('expired');
    }
    if (!TOKEN_KINDS.includes(token.Kind)) {
      return fail('invalid_credentials');
    }
    const agent = token.Kind === 'agent';
    const scope = storedScope(token.Scope, agent);
    // An agent acts with its owner's roles narrowed by its scope; a row that also pins roles or a profile was edited.
    if (scope === null || (agent && ((token.Roles ?? []).some(isNonEmptyString) || !!token.Profile))) {
      return fail('invalid_credentials');
    }
    // Read as no binding, a hand-written value would let the token act in every tenant.
    const bound: unknown = token.Tenant;
    if (bound !== undefined && bound !== null && !isTokenTenant(bound)) {
      return fail('invalid_credentials');
    }

    if (owner === null || (await this.Status.ownerRefusal(owner)) !== null) {
      return fail('invalid_credentials');
    }
    if (token.Profile && !(await this.profileAllowed(owner, token.Profile))) {
      return fail('invalid_credentials');
    }

    const record = token.toRecord(owner);
    const limits: Pick<Ceiling, 'permissions' | 'resources'> = {
      ...(scope?.permissions !== undefined ? { permissions: scope.permissions } : {}),
      ...(scope?.resources !== undefined ? { resources: scope.resources } : {}),
    };

    const validation = agent ? this.agentValidation(record, owner, limits) : this.ownerValidation(record, owner, limits);
    this.cache.set(hash, validation, Math.min(expiresAt, secretEnd), since);
    return validation;
  }

  private agentValidation(record: TokenRecord, owner: IdentityRef, limits: Pick<Ceiling, 'permissions' | 'resources'>): ValidatedToken {
    return {
      ok: true,
      identity: { type: 'agent', id: record.id },
      method: 'token',
      ceiling: { ...limits, reason: 'out_of_scope' },
      delegation: { onBehalfOf: owner, mode: 'inherit' },
      token: record,
    };
  }

  private ownerValidation(record: TokenRecord, owner: IdentityRef, limits: Pick<Ceiling, 'permissions' | 'resources'>): ValidatedToken {
    const ceiling: Ceiling = { ...(record.roles !== undefined ? { roles: record.roles } : {}), ...limits };
    return {
      ok: true,
      identity: owner,
      method: 'token',
      ...(Object.keys(ceiling).length > 0 ? { ceiling } : {}),
      ...(record.profile !== undefined ? { profile: record.profile } : {}),
      token: record,
    };
  }

  public async touch(id: string, ctx: AuthnContext, intervalSeconds: number): Promise<boolean> {
    const now = this.nowOf(ctx);
    const [validInterval] = _try_check_arg(_is_number(_finite(), _gte(0)))(intervalSeconds, 'intervalSeconds');
    if (!validInterval) {
      throw new InvalidOperation('the last-used interval must be a non-negative number of seconds');
    }
    if (!isNonEmptyString(id)) {
      return false;
    }

    const ip = typeof ctx.ip === 'string' && ctx.ip.length > 0 ? ctx.ip.slice(0, MAX_IP_LENGTH) : null;
    // A use without an ip clears the address of the previous one.
    const values = { LastUsedAt: DateTime.fromMillis(now), LastUsedIp: ip };
    const staleBefore = new Date(now - intervalSeconds * 1000);
    // The interval sits in the WHERE clause, so of several requests racing past the same stale read only one writes.
    const result = await AccessToken.update(values)
      .where('Uuid', id)
      .where(function () {
        this.whereNull('LastUsedAt');
        this.orWhere('LastUsedAt', '<', staleBefore);
      });
    const wrote = this.affected(result) > 0;
    // Also when another request wrote first: the stored stamp is then younger than the interval either way.
    this.cache.stamp(id, new Date(now), ip);
    return wrote;
  }

  private async profileAllowed(owner: IdentityRef, profile: string): Promise<boolean> {
    return (await this.Profiles.allowedProfiles(owner)).includes(profile);
  }

  /** What follows a write to one token: {@link changed}, then the event of the write. */
  private async tokenChanged(
    ctx: AuthnContext,
    now: number,
    type: 'token.revoke' | 'token.rotate' | 'token.update',
    owner: IdentityRef | null,
    token: AccessToken,
    event: { readonly data?: Record<string, unknown>; readonly actor?: PrincipalRef; readonly reason?: string },
  ): Promise<void> {
    await this.changed(credentialTag('token', token.Uuid));
    await this.publish(ctx, now, type, owner, { token: token.Uuid, kind: token.Kind, ...event.data }, event.actor, event.reason);
  }

  /** Evicts this process's cache, then tells the other caches; a bus failure never undoes the revocation. */
  protected async changed(tag: string): Promise<void> {
    this.cache.evict([tag]);
    // In a caller's transaction a validation before the commit reads the old row and caches it again, here and
    // elsewhere: the eviction is repeated, and the tag published, once the row is committed.
    await modelDriver(AccessToken).Transactions.afterCommit(() => this.announce(tag));
  }

  private async announce(tag: string): Promise<void> {
    // Not left to the bus: it waits for its members first, and rejects once it is disposed.
    this.cache.evict([tag]);
    try {
      await this.Bus.publish([tag]);
    } catch (err) {
      this.Log.error({ error: err, tag }, 'Could not publish ${tag}; the other processes drop it when their cache TTL ends');
    }
  }

  /** Audits a refusal by `action`'s hooks; any other error is left to the caller. */
  protected async publishRefusal(err: unknown, action: ActionName, ctx: AuthnContext, type: 'token.create' | 'token.revoke' | 'token.rotate' | 'token.update', owner: IdentityRef, actor?: PrincipalRef, data: Record<string, unknown> = {}): Promise<void> {
    const reason = hookRefusalOf(err, action)?.reason;
    if (reason) {
      await this.Audit.publishIn(ctx, { type, outcome: 'failure', reason, identity: { type: owner.type, id: owner.id }, ...(actor ? { actor } : {}), data });
    }
  }

  protected publish(ctx: AuthnContext, now: number, type: 'token.create' | 'token.revoke' | 'token.rotate' | 'token.update', owner: IdentityRef | null, data: Record<string, unknown>, actor?: PrincipalRef, reason?: string): Promise<void> {
    return this.Audit.publishIn({ ...ctx, now: new Date(now) }, {
      type,
      outcome: 'success',
      ...(reason ? { reason } : {}),
      // null: revokeById could not resolve the owner (row gone or lookup failed).
      ...(owner ? { identity: { type: owner.type, id: owner.id } } : {}),
      ...(actor ? { actor } : {}),
      data,
    });
  }

  /** The unrevoked token `id` of `owner`, or null; an expired one is returned too. */
  private async liveToken(owner: IdentityRef, id: string): Promise<AccessToken | null> {
    if (!isNonEmptyString(id)) {
      return null;
    }
    const rowId = await this.Owners.rowIdOf(owner);
    if (rowId === null) {
      return null;
    }
    return (await AccessToken.query().live().ofOwner(rowId).inTenant(ambientTenant()).where('Uuid', id).first()) ?? null;
  }

  /** An update that revokes the live tokens it is narrowed to, so of two concurrent revocations only one counts a token. */
  private revocation(now: number) {
    return AccessToken.update({ RevokedAt: DateTime.fromMillis(now) }).live();
  }

  /** False when token `id` was not live. */
  protected async revokeRow(id: string, now: number): Promise<boolean> {
    return this.affected(await this.revocation(now).where('Uuid', id)) > 0;
  }

  private nowOf(ctx: AuthnContext): number {
    const now = instant(ctx?.now);
    if (!Number.isFinite(now)) {
      throw new InvalidOperation('ctx.now must be a valid Date');
    }
    return now;
  }

  private checkGenerated(plaintext: unknown): void {
    const suffix = typeof plaintext === 'string' && plaintext.startsWith(this.Prefix) ? plaintext.slice(this.Prefix.length) : '';
    if (!BASE64URL.test(suffix) || suffix.length < Math.ceil((this.Length * 4) / 3) || (plaintext as string).length > MAX_TOKEN_LENGTH) {
      throw new UnexpectedServerError(`authn.token.generation minted a token without the configured prefix or length, or one over ${MAX_TOKEN_LENGTH} characters`);
    }
  }

  private affected(result: unknown): number {
    const rows = (result as { RowsAffected?: unknown } | undefined)?.RowsAffected;
    if (typeof rows !== 'number') {
      throw new UnexpectedServerError('The database driver did not report the number of updated rows');
    }
    return rows;
  }
}
