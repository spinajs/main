import type { BadRequest, ResourceNotFound } from '@spinajs/exceptions';
import type { TokenRecord, TokenScope } from '@spinajs/authn/contracts';

import { malformed, notFound } from '../policies/v3/errors.js';
import { instant } from '../v3/responses.js';

// Answers of the 3.0 token routes; the DTOs of dto/tokens.ts check and cap every field before TokenService sees it. No
// answer but the create answer, and no error message, carries a plaintext.

/** One answer for a foreign, an unknown and a malformed id, so the route tells nothing about other owners' tokens. */
export const tokenNotFound = (): ResourceNotFound => notFound('token_not_found', 'No such token');

export const invalidExpiry = (): BadRequest => malformed('invalid_expiry', 'expiresAt must be an ISO 8601 instant after now and within the configured maximum lifetime');
export const invalidTokenName = (): BadRequest => malformed('invalid_name', 'name must be a non-blank string of at most 128 characters');
export const invalidKind = (): BadRequest => malformed('invalid_kind', 'kind must be one of pat, service, agent');
export const invalidRoles = (): BadRequest => malformed('invalid_roles', 'roles must be a list of at most 64 role names of at most 128 characters');
export const invalidProfile = (): BadRequest => malformed('invalid_profile', 'profile must be a non-empty string of at most 128 characters');
export const invalidTokenScope = (): BadRequest => malformed('invalid_scope', 'scope must be { permissions?, resources?, agent? } within the limits');
export const invalidGrace = (): BadRequest => malformed('invalid_grace', 'graceSeconds must be a whole number of seconds from 0 to 604800');
export const invalidUpdateRoles = (): BadRequest => malformed('invalid_roles', 'roles must be a list of 1 to 64 role names of at most 128 characters');

function scopeEntry(s: TokenScope): Record<string, unknown> {
  return {
    ...(s.permissions !== undefined ? { permissions: [...s.permissions] } : {}),
    ...(s.resources !== undefined ? { resources: s.resources.map((r) => (r.id === undefined ? { type: r.type } : { type: r.type, id: r.id })) } : {}),
    ...(s.agent !== undefined ? { agent: s.agent } : {}),
  };
}

/** The wire shape of one token: ISO instants, absent values null. Never the plaintext or its hash. */
export function tokenEntry(r: TokenRecord, now: Date): Record<string, unknown> {
  return {
    Uuid: r.id,
    Name: r.name,
    Kind: r.kind,
    Roles: [...(r.roles ?? [])],
    Profile: r.profile ?? null,
    Scope: r.scope ? scopeEntry(r.scope) : null,
    CreatedAt: instant(r.createdAt),
    ExpiresAt: instant(r.expiresAt),
    LastUsedAt: instant(r.lastUsedAt),
    LastUsedIp: r.lastUsedIp ?? null,
    Expired: r.expiresAt.getTime() <= now.getTime(),
  };
}
