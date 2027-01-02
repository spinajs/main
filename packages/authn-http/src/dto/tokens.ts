import { Schema } from '@spinajs/validation';
import type { ResourceRef, TokenCreateOptions, TokenScope, TokenUpdate } from '@spinajs/authn/contracts';
import { bodyOf, fieldSchema, tokenIdField, tokenSecretField } from '@spinajs/authn/schemas';

import { AuthnInput, bounded, inlinePasswordField, instantField } from './base.js';

/** authn-token's own limits on a token name and its scope entries. */
const NAME_CAP = 128;
const ROLE_CAP = 128;
const ROLES_MAX = 64;
const PROFILE_CAP = 128;
const SCOPE_STRING_CAP = 256;
const SCOPE_ENTRIES_MAX = 1000;
/** The longest grace a rotation may leave the old secret: seven days, as in authn-token. */
const GRACE_MAX = 604_800;

const nameField = { ...bounded(NAME_CAP), pattern: '\\S' } as const;
const rolesField = { type: 'array', maxItems: ROLES_MAX, items: bounded(ROLE_CAP) } as const;

const scopeField = {
  type: 'object',
  additionalProperties: false,
  properties: {
    permissions: { type: 'array', maxItems: SCOPE_ENTRIES_MAX, items: bounded(SCOPE_STRING_CAP) },
    resources: {
      type: 'array',
      maxItems: SCOPE_ENTRIES_MAX,
      items: { type: 'object', additionalProperties: false, required: ['type'], properties: { type: bounded(SCOPE_STRING_CAP), id: bounded(SCOPE_STRING_CAP) } },
    },
    agent: { type: 'boolean' },
  },
} as const;

/** A copy of the scope with the contract's keys only. */
function scopeOf(s: NonNullable<AuthnTokenCreateBody['scope']>): TokenScope {
  const resources = s.resources?.map((r): ResourceRef => (r.id === undefined ? { type: r.type } : { type: r.type, id: r.id }));
  return { ...(s.permissions !== undefined ? { permissions: [...s.permissions] } : {}), ...(resources !== undefined ? { resources } : {}), ...(s.agent !== undefined ? { agent: s.agent } : {}) };
}

export const TOKEN_ID_PARAM = fieldSchema('authn.param.tokenId', tokenIdField);

@Schema(
  bodyOf(
    ['name', 'expiresAt'],
    {
      name: nameField,
      expiresAt: instantField,
      kind: { type: 'string', enum: ['pat', 'service', 'agent'] },
      roles: rolesField,
      profile: bounded(PROFILE_CAP),
      scope: scopeField,
      reauthPassword: inlinePasswordField,
    },
    'authn.TokenCreateBody',
  ),
)
export class AuthnTokenCreateBody extends AuthnInput {
  public readonly name: string;
  public readonly expiresAt: string;
  public readonly kind?: 'pat' | 'service' | 'agent';
  public readonly roles?: readonly string[];
  public readonly profile?: string;
  public readonly scope?: { readonly permissions?: readonly string[]; readonly resources?: readonly { readonly type: string; readonly id?: string }[]; readonly agent?: boolean };
  public readonly reauthPassword?: string;

  /**
   * What TokenService takes. It checks the expiry against the caps, the roles against the owner's, the profile against
   * TokenProfilePolicy and the scope against the kind.
   */
  public options(): TokenCreateOptions {
    const { name, roles, profile, scope } = this;
    const opts = { name, expiresAt: new Date(this.expiresAt), kind: this.kind ?? 'pat', ...(roles !== undefined ? { roles: [...roles] } : {}), ...(profile !== undefined ? { profile } : {}), ...(scope !== undefined ? { scope: scopeOf(scope) } : {}) };
    return opts as TokenCreateOptions;
  }
}

@Schema(bodyOf([], { graceSeconds: { type: 'integer', minimum: 0, maximum: GRACE_MAX }, reauthPassword: inlinePasswordField }, 'authn.TokenRotateBody'))
export class AuthnTokenRotateBody extends AuthnInput {
  public readonly graceSeconds?: number;
  public readonly reauthPassword?: string;
}

// An empty list would unpin the token, which is not narrowing.
@Schema(bodyOf([], { name: nameField, roles: { ...rolesField, minItems: 1 }, expiresAt: instantField }, 'authn.TokenUpdateBody'))
export class AuthnTokenUpdateBody extends AuthnInput {
  public readonly name?: string;
  public readonly roles?: readonly string[];
  public readonly expiresAt?: string;

  /** The fields the body names; TokenService checks that they only narrow. */
  public change(): TokenUpdate {
    const { name, roles, expiresAt } = this;
    return { ...(name !== undefined ? { name } : {}), ...(roles !== undefined ? { roles: [...roles] } : {}), ...(expiresAt !== undefined ? { expiresAt: new Date(expiresAt) } : {}) };
  }
}

/** RFC 7009's request: `token_type_hint` is taken and ignored, as the route revokes access tokens only. */
@Schema(bodyOf(['token'], { token: tokenSecretField, token_type_hint: { type: 'string', maxLength: 64 } }, 'authn.TokenRevokeBody'))
export class AuthnTokenRevokeBody extends AuthnInput {
  public readonly token: string;
  public readonly token_type_hint?: string;
}
