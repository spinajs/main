import { Autoinject, PerChildInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import '../register-schema.js';
import { InvalidArgument } from '@spinajs/exceptions';
import { _between, _check_arg, _contains, _custom, _is_array, _is_array_of, _is_string, _non_empty, _try_check_arg, isNonEmptyString, isPlainObject, toEpochMs } from '@spinajs/util';
import { RoleSource } from '@spinajs/authn/contracts';
import type { IdentityRef, Principal, ResourceRef, TokenCreateOptions, TokenKind, TokenScope } from '@spinajs/authn/contracts';

import { TOKEN_KINDS } from '../models/AccessToken.js';
import type { AccessToken } from '../models/AccessToken.js';
import { parseScope } from '../scope.js';

const MAX_NAME_LENGTH = 128;
/** Width of the comma-joined `Roles` column. */
const MAX_ROLES_LENGTH = 512;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export const INVALID_SCOPE = Object.freeze({ ok: false, reason: 'invalid_scope' } as const);
export const INVALID_EXPIRY = Object.freeze({ ok: false, reason: 'invalid_expiry' } as const);

export type LimitRefusal = typeof INVALID_SCOPE | typeof INVALID_EXPIRY;

/** What a create asked for, parsed before the hooks run: a hook may only narrow it. */
export interface AskedToken {
  readonly kind: unknown;
  readonly roles: string[] | undefined | null;
  readonly scope: TokenScope | undefined | null;
  /** Allowed by the TokenProfilePolicy. */
  readonly profile: string | undefined;
}

/** What a create may store. */
export interface GrantedToken {
  readonly ok: true;
  readonly name: string;
  readonly kind: TokenKind;
  readonly roles: string[] | undefined;
  readonly scope: TokenScope | undefined;
  readonly expiresAt: number;
}

/** What an update asks for; undefined leaves a field as it is, null roles are malformed. */
export interface AskedChange {
  readonly name: string | undefined;
  readonly roles: string[] | undefined | null;
  readonly expiresAt: number | undefined;
}

const sameResource = (a: ResourceRef, b: ResourceRef): boolean => a.type === b.type && a.id === b.id;

/** True when `got` keeps within `limit`; an undefined limit is none. */
function within<T>(limit: readonly T[] | undefined, got: readonly T[] | undefined, same: (a: T, b: T) => boolean = Object.is): boolean {
  return limit === undefined || (got !== undefined && got.every((g) => limit.some((l) => same(l, g))));
}

/** False when the hooked request asks for more than the caller did: another kind or profile, a role, a permission or a resource it left out. */
function narrows(asked: AskedToken, kind: unknown, roles: string[] | undefined, scope: TokenScope | undefined, profile: unknown): boolean {
  if (kind !== asked.kind || profile !== asked.profile || asked.roles === null || asked.scope === null) {
    return false;
  }
  const limits = asked.scope;
  return within(asked.roles, roles) && (limits === undefined || (within(limits.permissions, scope?.permissions) && within(limits.resources, scope?.resources, sameResource)));
}

/** The trimmed name; InvalidArgument for anything but 1 to 128 characters. */
function checkedName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim() : '';
  _check_arg(_between(1, MAX_NAME_LENGTH, new InvalidArgument(`token name must be 1 to ${MAX_NAME_LENGTH} characters`)))(name, 'name');
  return name;
}

/** Null for an unknown kind, or for one that disagrees with the agent flag of the scope or pins roles or a profile on an agent. */
function kindOf(raw: Record<string, unknown>): TokenKind | null {
  const [known, kind] = _try_check_arg(_is_string(_contains(TOKEN_KINDS)))(raw.kind, 'kind');
  const scopedToAgent = isPlainObject(raw.scope) && raw.scope.agent === true;
  if (!known || scopedToAgent !== (kind === 'agent')) {
    return null;
  }
  return scopedToAgent && (raw.roles !== undefined || raw.profile !== undefined) ? null : (kind as TokenKind);
}

/** undefined: absent; null: malformed. */
function parseRoles(roles: unknown): string[] | undefined | null {
  if (roles === undefined) {
    return undefined;
  }
  // Roles is a comma-joined column: a comma would smuggle in a second role.
  const [ok, valid] = _try_check_arg(_is_array(), _non_empty(), _is_array_of(_is_string(_non_empty(), _custom((r: string) => !r.includes(',')))))(roles, 'roles');
  if (!ok) {
    return null;
  }
  const unique = [...new Set(valid as string[])];
  // Postgres and strict mysql would throw on overflow; non-strict mysql would cut the last role to another name.
  return unique.join(',').length <= MAX_ROLES_LENGTH ? unique : null;
}

/**
 * What a token may be given: its name, kind, roles, scope and expiry. Callers and hooks can bypass the types, so every
 * field is checked as unknown.
 */
@PerChildInstance()
export class TokenLimits {
  @Config('authn.token.maxTtlDays')
  protected MaxTtlDays: number;

  @Config('authn.token.agentMaxTtlMinutes')
  protected AgentMaxTtlMinutes: number;

  @Autoinject(RoleSource, { optional: true })
  protected Roles: RoleSource | undefined;

  /** Reads the request of the caller, which a hook cannot change afterwards. */
  public asked(opts: TokenCreateOptions, profile: string | undefined): AskedToken {
    const raw: Record<string, unknown> = isPlainObject(opts) ? opts : {};
    return { kind: raw.kind, roles: parseRoles(raw.roles), scope: parseScope(raw.scope, raw.kind === 'agent'), profile };
  }

  /** What `opts`, which hooks may have changed since `asked`, may store; the owner's roles are left to {@link ownerHolds}. */
  public granted(opts: TokenCreateOptions, asked: AskedToken, now: number): GrantedToken | LimitRefusal {
    const raw: Record<string, unknown> = isPlainObject(opts) ? opts : {};
    const kind = kindOf(raw);
    if (kind === null) {
      return INVALID_SCOPE;
    }

    const agent = kind === 'agent';
    const roles = parseRoles(raw.roles);
    const scope = parseScope(raw.scope, agent);
    if (roles === null || scope === null) {
      return INVALID_SCOPE;
    }

    const expiresAt = toEpochMs(raw.expiresAt);
    // Written this way round, a cap that is no number refuses every expiry.
    if (expiresAt === undefined || !(expiresAt > now && expiresAt <= now + this.maxTtlMs(agent))) {
      return INVALID_EXPIRY;
    }

    if (!narrows(asked, kind, roles, scope, raw.profile)) {
      return INVALID_SCOPE;
    }
    return { ok: true, name: checkedName(raw.name), kind, roles, scope, expiresAt };
  }

  private maxTtlMs(agent: boolean): number {
    const ttl = this.MaxTtlDays * DAY_MS;
    return agent ? Math.min(ttl, this.AgentMaxTtlMinutes * MINUTE_MS) : ttl;
  }

  /** Reads only the three keys an update knows. */
  public askedChange(change: unknown): AskedChange {
    const raw: Record<string, unknown> = isPlainObject(change) ? change : {};
    return {
      name: raw.name === undefined ? undefined : checkedName(raw.name),
      roles: parseRoles(raw.roles),
      expiresAt: raw.expiresAt === undefined ? undefined : (toEpochMs(raw.expiresAt) ?? Number.NaN),
    };
  }

  /** Why an update cannot make these changes to `token`, or null; a change may only narrow it. */
  public async changeRefusal(owner: IdentityRef, token: AccessToken, { roles, expiresAt }: AskedChange, now: number): Promise<LimitRefusal | null> {
    if (roles === null) {
      return INVALID_SCOPE;
    }
    if (roles !== undefined) {
      const current = (token.Roles ?? []).filter(isNonEmptyString);
      // A token without roles holds all its owner's; pinning it to some narrows it, but only to roles the owner has.
      const allowed = token.Kind === 'agent' ? false : current.length > 0 ? roles.every((r) => current.includes(r)) : await this.ownerHolds(owner, roles);
      if (!allowed) {
        return INVALID_SCOPE;
      }
    }
    return expiresAt === undefined || (expiresAt > now && expiresAt <= token.expiry()) ? null : INVALID_EXPIRY;
  }

  /**
   * Defence in depth: a token never stands above its owner. authz-rbac's ceiling stays authoritative at check time.
   * Without a registered RoleSource the roles are stored as given.
   */
  public async ownerHolds(owner: IdentityRef, roles: readonly string[]): Promise<boolean> {
    if (this.Roles === undefined) {
      return true;
    }

    const principal: Principal = { type: owner.type, id: owner.id, authenticated: true, source: 'token', attributes: {} };
    const held = new Set((await this.Roles.rolesOf(principal)).map((r) => r.role));
    return roles.every((r) => held.has(r));
  }
}
