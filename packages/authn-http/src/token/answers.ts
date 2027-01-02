import { NotFound } from '@spinajs/http';
import type { BadRequestResponse } from '@spinajs/http';
import type { TokenRecord, TokenScope } from '@spinajs/authn/contracts';
import { TOKEN_GRACE_SECONDS_MAX, TOKEN_NAME_MAX } from '@spinajs/authn/schemas';

import { TOKEN_PROFILE_CAP, TOKEN_ROLES_MAX, TOKEN_ROLE_CAP } from '../dto/tokens.js';
import { NO_STORE, badRequest, instant } from '../v3/responses.js';

// Answers of the 3.0 token routes; the DTOs of dto/tokens.ts check and cap every field before TokenService sees it. No
// answer but the create answer, and no error message, carries a plaintext.

/** One answer for a foreign, an unknown and a malformed id, so the route tells nothing about other owners' tokens. */
export const tokenNotFound = (): NotFound => new NotFound({ error: 'token_not_found', message: 'No such token' }, { Headers: [NO_STORE] });

export const invalidExpiry = (): BadRequestResponse => badRequest('invalid_expiry', 'expiresAt must be an ISO 8601 instant after now and within the configured maximum lifetime');
export const invalidTokenName = (): BadRequestResponse => badRequest('invalid_name', `name must be a non-blank string of at most ${TOKEN_NAME_MAX} characters`);
export const invalidKind = (): BadRequestResponse => badRequest('invalid_kind', 'kind must be one of pat, service, agent');
export const invalidRoles = (): BadRequestResponse => badRequest('invalid_roles', `roles must be a list of at most ${TOKEN_ROLES_MAX} role names of at most ${TOKEN_ROLE_CAP} characters`);
export const invalidProfile = (): BadRequestResponse => badRequest('invalid_profile', `profile must be a non-empty string of at most ${TOKEN_PROFILE_CAP} characters`);
export const invalidTokenScope = (): BadRequestResponse => badRequest('invalid_scope', 'scope must be { permissions?, resources?, agent? } within the limits');
export const invalidGrace = (): BadRequestResponse => badRequest('invalid_grace', `graceSeconds must be a whole number of seconds from 0 to ${TOKEN_GRACE_SECONDS_MAX}`);
export const invalidUpdateRoles = (): BadRequestResponse => badRequest('invalid_roles', `roles must be a list of 1 to ${TOKEN_ROLES_MAX} role names of at most ${TOKEN_ROLE_CAP} characters`);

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
