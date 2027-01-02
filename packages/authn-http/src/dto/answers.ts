import type { IdentityRef, PasskeyCeremony, TokenRecord, TokenScope } from '@spinajs/authn/contracts';
import { Schema } from '@spinajs/validation';

// The answers and error bodies of the routes, named by the `@returns` and `@response` tags of the controllers.

const text = { type: 'string' } as const;
const texts = { type: 'array', items: text } as const;
const flag = { type: 'boolean' } as const;
const count = { type: 'integer' } as const;
const instant = { type: 'string', format: 'date-time' } as const;
const open = { type: 'object', additionalProperties: true } as const;
const orNull = <T extends object>(field: T) => ({ ...field, nullable: true }) as const;

/** An object that is not closed: an answer may gain fields. */
const answerOf = (required: readonly string[], properties: Record<string, object>, description?: string) => ({ type: 'object', required, properties, ...(description ? { description } : {}) });

/** The form in which http-swagger takes the name of another answer. */
const named = (name: string) => ({ type: 'object', description: name }) as const;

const ref = answerOf(['type', 'id'], { type: text, id: text });

const principalFields = {
  Identity: ref,
  Authn: orNull(
    answerOf(['method', 'strategy', 'assurance', 'mfa', 'authenticatedAt'], {
      method: text,
      strategy: text,
      assurance: { type: 'string', enum: ['aal1', 'aal2'] },
      mfa: texts,
      authenticatedAt: instant,
      impersonator: ref,
    }),
  ),
  Access: { ...open, description: "@spinajs/users: the principal's access summary (GET /user/access)" },
};

@Schema({ ...answerOf(['Identity', 'Authn'], principalFields, 'The principal summary; AuthnResponseExtensions add fields'), additionalProperties: true })
export class AuthnPrincipalAnswer {
  public readonly Identity: IdentityRef;
  public readonly Authn: {
    readonly method: string;
    readonly strategy: string;
    readonly assurance: 'aal1' | 'aal2';
    readonly mfa: readonly string[];
    readonly authenticatedAt: string;
    readonly impersonator?: IdentityRef;
  } | null;
  readonly [field: string]: unknown;
}

@Schema(
  answerOf(
    ['MfaRequired', 'MfaEnrol'],
    { MfaRequired: texts, MfaEnrol: { ...texts, description: 'the steps of MfaRequired to enrol (POST /user/mfa) before they can be verified' } },
    'A pending (pre-MFA) session',
  ),
)
export class AuthnPendingAnswer {
  public readonly MfaRequired: readonly string[];
  public readonly MfaEnrol: readonly string[];
}

@Schema({ oneOf: [named('AuthnPrincipalAnswer'), named('AuthnPendingAnswer')] })
export class AuthnLoginAnswer {}

@Schema({ ...answerOf(['Identity', 'Authn', 'ActiveRole'], { ...principalFields, ActiveRole: text }, 'The principal summary narrowed to the active role'), additionalProperties: true })
export class AuthnRoleSwitchAnswer extends AuthnPrincipalAnswer {
  public readonly ActiveRole: string;
}

@Schema(
  answerOf(['ActiveRole', 'Roles'], {
    ActiveRole: { ...orNull(text), description: "null before any switch: every held role applies; '' for none" },
    Roles: { type: 'array', items: answerOf(['role', 'requirePassword'], { role: text, requirePassword: flag }) },
  }),
)
export class AuthnActiveRoleState {
  public readonly ActiveRole: string | null;
  public readonly Roles: readonly { readonly role: string; readonly requirePassword: boolean }[];
}

@Schema(answerOf(['Active'], { Active: flag, Impersonator: ref, Target: ref, StartedAt: instant }))
export class AuthnImpersonationState {
  public readonly Active: boolean;
  public readonly Impersonator?: IdentityRef;
  public readonly Target?: IdentityRef;
  public readonly StartedAt?: string;
}

@Schema({ oneOf: [named('AuthnPrincipalAnswer'), named('AuthnImpersonationState')] })
export class AuthnImpersonationAnswer {}

@Schema(answerOf(['Handle', 'Created', 'LastSeen', 'Current'], { Handle: text, Created: instant, LastSeen: instant, Ip: text, UserAgent: text, Current: flag }))
export class AuthnSessionEntry {
  public readonly Handle: string;
  public readonly Created: string;
  public readonly LastSeen: string;
  public readonly Ip?: string;
  public readonly UserAgent?: string;
  public readonly Current: boolean;
}

@Schema(answerOf(['Revoked'], { Revoked: count }))
export class AuthnSessionsRevoked {
  public readonly Revoked: number;
}

@Schema(
  answerOf(['Uuid', 'Name', 'Kind', 'Roles', 'Profile', 'Scope', 'CreatedAt', 'ExpiresAt', 'LastUsedAt', 'LastUsedIp', 'Expired'], {
    Uuid: text,
    Name: text,
    Kind: { type: 'string', enum: ['pat', 'service', 'agent'] },
    Roles: texts,
    Profile: orNull(text),
    Scope: {
      type: 'object',
      nullable: true,
      properties: { permissions: texts, resources: { type: 'array', items: answerOf(['type'], { type: text, id: text }) }, agent: flag },
    },
    CreatedAt: instant,
    ExpiresAt: instant,
    LastUsedAt: orNull(instant),
    LastUsedIp: orNull(text),
    Expired: flag,
  }),
)
export class AuthnTokenEntry {
  public readonly Uuid: string;
  public readonly Name: string;
  public readonly Kind: TokenRecord['kind'];
  public readonly Roles: readonly string[];
  public readonly Profile: string | null;
  public readonly Scope: TokenScope | null;
  /** This and `ExpiresAt`: null only for a stored value that cannot be read, which the schema leaves out. */
  public readonly CreatedAt: string | null;
  public readonly ExpiresAt: string | null;
  public readonly LastUsedAt: string | null;
  public readonly LastUsedIp: string | null;
  public readonly Expired: boolean;
}

@Schema(answerOf(['Token', 'Plaintext'], { Token: named('AuthnTokenEntry'), Plaintext: { ...text, description: 'shown once' } }))
export class AuthnTokenCreated {
  public readonly Token: AuthnTokenEntry;
  public readonly Plaintext: string;
}

@Schema(answerOf(['Token'], { Token: named('AuthnTokenEntry') }))
export class AuthnTokenUpdated {
  public readonly Token: AuthnTokenEntry;
}

@Schema(answerOf(['steps'], { steps: { type: 'array', items: answerOf(['name', 'enrolled'], { name: text, enrolled: flag }) } }))
export class AuthnMfaStatus {
  public readonly steps: readonly { readonly name: string; readonly enrolled: boolean }[];
}

@Schema(answerOf(['provisioning'], { provisioning: { ...text, description: 'the otpauth:// URI, shown once' } }))
export class AuthnMfaProvisioning {
  public readonly provisioning: string;
}

@Schema(answerOf(['recoveryCodes'], { recoveryCodes: { ...texts, description: 'single use, shown once' } }))
export class AuthnRecoveryCodes {
  public readonly recoveryCodes: readonly string[];
}

@Schema(answerOf(['Ok'], { Ok: { type: 'boolean', enum: [true] } }))
export class AuthnOk {
  public readonly Ok: true;
}

@Schema({ type: 'object', properties: {}, description: 'Always {}: the answer tells nothing' })
export class AuthnEmpty {}

@Schema(answerOf(['status'], { status: { type: 'string', enum: ['accepted'] } }, 'The same for a new account and a taken address'))
export class AuthnRegistrationAnswer {
  public readonly status: 'accepted';
}

@Schema(
  answerOf(['challengeId', 'options'], {
    challengeId: text,
    options: { ...open, description: 'PublicKeyCredentialRequestOptionsJSON or PublicKeyCredentialCreationOptionsJSON for navigator.credentials' },
  }),
)
export class AuthnPasskeyCeremony {
  public readonly challengeId: string;
  public readonly options: PasskeyCeremony['options'];
}

@Schema(answerOf(['id', 'name', 'transports', 'createdAt', 'lastUsedAt'], { id: text, name: orNull(text), transports: texts, createdAt: instant, lastUsedAt: orNull(instant) }))
export class AuthnPasskeyEntry {
  public readonly id: string;
  public readonly name: string | null;
  public readonly transports: readonly string[];
  /** Null as `AuthnTokenEntry.CreatedAt` is. */
  public readonly createdAt: string | null;
  public readonly lastUsedAt: string | null;
}

@Schema(answerOf(['expired', 'resetMailRequested'], { expired: flag, resetMailRequested: flag }))
export class AuthnPasswordResetAdminAnswer {
  public readonly expired: boolean;
  public readonly resetMailRequested: boolean;
}

@Schema(answerOf(['reset'], { reset: { ...flag, description: 'an enrolment or a begun one existed' } }))
export class AuthnMfaResetAnswer {
  public readonly reset: boolean;
}

@Schema(answerOf(['revoked'], { revoked: count }))
export class AuthnRevokedCount {
  public readonly revoked: number;
}

@Schema(answerOf(['minLength', 'maxLength'], { minLength: count, maxLength: count, pattern: text, description: text }))
export class AuthnPasswordPolicy {
  public readonly minLength: number;
  public readonly maxLength: number;
  public readonly pattern?: string;
  public readonly description?: string;
}

@Schema(answerOf(['id', 'nonce', 'expiresAt'], { id: text, nonce: text, expiresAt: instant }))
export class AuthnKeyChallenge {
  public readonly id: string;
  public readonly nonce: string;
  public readonly expiresAt: string;
}

@Schema(
  answerOf(['kid', 'name', 'alg', 'jwk', 'thumbprint', 'scope', 'createdAt', 'expiresAt', 'lastUsedAt', 'revokedAt', 'revoked', 'expired'], {
    kid: text,
    name: orNull(text),
    alg: text,
    jwk: answerOf(['kty', 'crv', 'x'], { kty: text, crv: text, x: text, y: text }),
    thumbprint: text,
    scope: orNull(open),
    createdAt: orNull(instant),
    expiresAt: orNull(instant),
    lastUsedAt: orNull(instant),
    revokedAt: orNull(instant),
    revoked: flag,
    expired: flag,
  }),
)
export class AuthnKeyEntry {
  public readonly kid: string;
  public readonly name: string | null;
  public readonly alg: string;
  public readonly jwk: { readonly kty: string; readonly crv: string; readonly x: string; readonly y?: string };
  public readonly thumbprint: string;
  public readonly scope: unknown;
  public readonly createdAt: string | null;
  public readonly expiresAt: string | null;
  public readonly lastUsedAt: string | null;
  public readonly revokedAt: string | null;
  public readonly revoked: boolean;
  public readonly expired: boolean;
}

@Schema(
  answerOf(
    ['error', 'message'],
    { error: answerOf(['code', 'message'], { code: { type: 'string', enum: ['E_AUTH_FAILED'] }, message: text }), message: text },
    'The one body of a failed authentication (login, MFA, re-authentication)',
  ),
)
export class AuthnFailure {
  public readonly error: { readonly code: 'E_AUTH_FAILED'; readonly message: string };
  public readonly message: string;
}

@Schema(
  answerOf(
    ['error', 'message'],
    { error: { ...text, description: 'a stable code: unauthenticated, session_required, fresh_auth_required, fresh_mfa_required, role_not_held, ...' }, message: text },
    'The body of a refused request',
  ),
)
export class AuthnError {
  public readonly error: string;
  public readonly message: string;
}

@Schema({ oneOf: [named('AuthnFailure'), named('AuthnError')] })
export class AuthnUnauthorized {}
