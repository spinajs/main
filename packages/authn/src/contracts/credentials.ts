import type { AuthnEvent } from './audit.js';
import type { AuthnFacts, Ceiling } from './principal.js';
import type { SessionHandle } from './session.js';

/** Raw credentials as extracted from a request or passed by code. */
export type Credentials =
  | { readonly kind: 'password'; readonly login: string; readonly password: string }
  /** spt_… API token or a JWT. */
  | { readonly kind: 'bearer'; readonly token: string }
  /** Client assertion signed by a registered key. */
  | { readonly kind: 'jws-assertion'; readonly jws: string }
  /** RFC 9421 subset. */
  | { readonly kind: 'http-signature'; readonly request: SignedRequest }
  | { readonly kind: 'key-challenge'; readonly keyId: string; readonly challengeId: string; readonly signature: string }
  /** OIDC code, SAML response, LDAP bind. */
  | { readonly kind: 'external'; readonly provider: string; readonly payload: Readonly<Record<string, unknown>> }
  | { readonly kind: string; readonly [k: string]: unknown };

export interface SignedRequest {
  readonly method: string;
  readonly targetUri: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
}

/** Facts about the attempt, filled by authn-http or the caller. */
export interface AuthnContext {
  /** From the trusted-proxy chain only (A05). */
  readonly ip?: string;
  readonly userAgent?: string;
  readonly now: Date;
  /**
   * Set only by server code that checks again a credential it accepted at this instant, as a socket re-check does; never
   * from a request. It turns replay protection off: a strategy whose credential works once judges the credential's own
   * times at this instant and claims nothing, but reads its key and any revocation at `now`. Other strategies ignore it.
   */
  readonly acceptedAt?: Date;
  /** Present when completing MFA or re-authenticating. */
  readonly session?: SessionHandle;
  readonly purpose: 'login' | 'request' | 'reauth' | 'link';
}

export interface IdentityRef {
  readonly type: 'user' | 'service' | (string & {});
  /** users.Uuid for users. */
  readonly id: string;
}

export interface ExternalSubject {
  readonly provider: string;
  readonly subject: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly claims?: Readonly<Record<string, unknown>>;
  /** The IdP session id (OIDC `sid`); the session keeps it in AuthnFacts.external for back-channel logout. */
  readonly sid?: string;
}

/** Bad credentials yield a failure result; they are never thrown. */
export type AuthenticationResult =
  | {
      readonly status: 'success';
      readonly identity: IdentityRef;
      readonly facts: Omit<AuthnFacts, 'authenticatedAt'>;
      /** Token or key scope. */
      readonly ceiling?: Ceiling;
      /** Agent tokens. */
      readonly delegation?: { readonly onBehalfOf: IdentityRef; readonly mode: 'inherit' | 'intersect' };
      /** Set when an interactive login issued one. */
      readonly session?: SessionHandle;
      /** StrategyOutcome.attributes, passed to principalOf under the same rules; the session does not keep them. */
      readonly attributes?: Readonly<Record<string, unknown>>;
    }
  | { readonly status: 'mfa_required'; readonly pending: SessionHandle; readonly steps: readonly string[] }
  | {
      readonly status: 'failure';
      readonly reason: AuthnFailure;
      /** Set only when reason is 'throttled'; the HTTP layer sends it as Retry-After (A02, A06). */
      readonly retryAfterSeconds?: number;
    };

/** Goes to audit only; HTTP answers one shape for all of them (A02). */
export type AuthnFailure = 'invalid_credentials' | 'throttled' | 'unsupported_credentials' | 'expired' | 'revoked' | 'not_linked' | 'unverified_address';

export type StrategyOutcome =
  | {
      readonly ok: true;
      /** One of identity and external. */
      readonly identity?: IdentityRef;
      readonly external?: ExternalSubject;
      readonly method: string;
      readonly ceiling?: Ceiling;
      readonly delegation?: { readonly onBehalfOf: IdentityRef; readonly mode: 'inherit' | 'intersect' };
      /**
       * Merged into Principal.attributes. ABAC may read them, so they count as asserted by the strategy: it sets only keys it owns (today
       * profile: a token's Profile travels as attributes.profile, §18.3(e)), from server-side records or validated claims, never from raw
       * request input. Keys that PrincipalFactory or a PrincipalAttributeProvider derives win over them. They apply to per-request
       * credentials; sessions do not keep them.
       */
      readonly attributes?: Readonly<Record<string, unknown>>;
      /** Default 'aal1'. 'aal2' only for a credential that is two factors on its own: a passkey with user verification (D7). */
      readonly assurance?: 'aal1' | 'aal2';
      /**
       * AuthnFacts.mfaAt of the login's session. Only for a second factor this verification saw itself, as a passkey with user
       * verification: an external provider's may be hours old. Ignored for per-request credentials.
       */
      readonly mfaAt?: Date;
      /**
       * The tenant the credential is bound to: a tenant id, '*' across all tenants. It becomes AuthnFacts.tenant of a
       * per-request success; an interactive login's session is bound by its issuer, and this is ignored there.
       */
      readonly tenant?: string;
    }
  | {
      readonly ok: false;
      readonly reason: AuthnFailure;
      /** Only with reason 'throttled' (a strategy short of capacity, not a backoff): seconds the client should wait; the service answers 1 when absent. */
      readonly retryAfterSeconds?: number;
      /**
       * What the failure event names when the caller proved to hold a stored credential that is not accepted: its owner and, in `data`,
       * its public id. Not for a credential found by an id or a login alone. Never the credential or its hash. AuthenticationResult
       * does not carry it.
       */
      readonly audit?: Pick<AuthnEvent, 'identity' | 'data'>;
    };
