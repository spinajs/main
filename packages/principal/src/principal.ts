/** 'users', 'file', 'ArrowCampaign', 'job', 'dir' */
export type ResourceType = string;
export interface ResourceRef {
  readonly type: ResourceType;
  /** Absent = type-level (collections, "some row"). */
  readonly id?: string;
}

export type PrincipalType = 'user' | 'anonymous' | 'unattended' | 'system' | 'service' | 'link' | 'agent' | 'group' | (string & {});
export interface PrincipalRef {
  readonly type: PrincipalType;
  readonly id: string;
}

export interface Principal extends PrincipalRef {
  /** False for anonymous and unattended; true for a link bearer. */
  readonly authenticated: boolean;
  /** 'session' | 'token' | 'link' | 'runAs' | 'queue' | app */
  readonly source: string;
  /** Agents, delegated tokens; the answer is at most the delegate's. */
  readonly onBehalfOf?: Principal;
  /** With onBehalfOf; default 'intersect'. */
  readonly delegation?: 'intersect' | 'inherit';
  /** Identities that also speak in this request (the signed-in user behind a link). */
  readonly companions?: readonly PrincipalRef[];
  readonly ceiling?: Ceiling;
  readonly attributes: Readonly<Record<string, unknown>>;
  /** The User model or app object; opaque to authz. */
  readonly identity?: unknown;
  /** Set by authn; conditions read 'principal.authn.*'. */
  readonly authn?: AuthnFacts;
}

export interface AuthnFacts {
  /** 'password' | 'token' | 'jws' | 'http-signature' | 'oidc' | 'ldap' | 'saml' */
  readonly method: string;
  /** Configured strategy name: 'local', 'token', 'keys', 'oidc:google'. */
  readonly strategy: string;
  /** 'aal2' when an MFA step passed. */
  readonly assurance: 'aal1' | 'aal2';
  /** Passed steps: ['totp']. */
  readonly mfa: readonly string[];
  readonly authenticatedAt: Date;
  /** Set while impersonating. */
  readonly impersonator?: PrincipalRef;
  /** Hashed session id, never the raw one. */
  readonly sessionHandle?: string;
  /** The external login the session came from; `sid` is the IdP session id that back-channel logout names. */
  readonly external?: { readonly provider: string; readonly sid?: string };
  /** The tenant the session or per-request credential is bound to: a tenant id, '*' across all tenants; absent when bound to none. */
  readonly tenant?: string;
}

export interface Ceiling {
  readonly roles?: readonly string[];
  /** Globs: 'file:*', 'project:read'. */
  readonly permissions?: readonly string[];
  /** Each covers itself and its descendants; [] covers nothing. */
  readonly resources?: readonly ResourceRef[];
  readonly expiresAt?: Date;
  /** Deny code when the ceiling fails; default 'ceiling'. */
  readonly reason?: string;
}

// Singletons: the engine recognises them by identity, not by shape.
/** @spinajs system-principal */
export const SYSTEM: Principal = Object.freeze({
  type: 'system',
  id: 'system',
  authenticated: true,
  source: 'runAs',
  attributes: Object.freeze({}),
});

export const UNATTENDED: Principal = Object.freeze({
  type: 'unattended',
  id: 'unattended',
  authenticated: false,
  source: 'unattended',
  attributes: Object.freeze({}),
});

// Feeds cache keys and invalidation tags, so it must be injective: the type
// part never contains ':', which leaves the first ':' as the separator.
export const principalKey = (p: PrincipalRef): string => `${p.type.replace(/%/g, '%25').replace(/:/g, '%3A')}:${p.id}`;

/** The inverse of `principalKey` for a non-empty type and id; undefined for any other string. */
export function parsePrincipalKey(key: string): PrincipalRef | undefined {
  const at = key.indexOf(':');
  if (at <= 0 || at === key.length - 1) return undefined;
  const type = key.slice(0, at);
  if (/%(?!25|3A)/.test(type)) return undefined;
  return { type: type.replace(/%3A/g, ':').replace(/%25/g, '%'), id: key.slice(at + 1) };
}

export const sameRef = (a: PrincipalRef, b: PrincipalRef): boolean => a.type === b.type && a.id === b.id;

const canonicalSet = (values: readonly string[] | undefined): string[] | null => (values == null ? null : [...new Set(values)].sort());

// A collision here would serve one principal another's cached decision, so
// this is a canonical serialization rather than a short hash. null marks an
// absent field and stays distinct from [] (absent restricts nothing, [] covers
// nothing). A null read back from JSON counts as absent; the ceiling
// evaluator must apply the same rule.
export const ceilingHash = (c: Ceiling | undefined): string => {
  if (c == null) {
    return '';
  }

  const expires = c.expiresAt == null ? null : c.expiresAt.getTime();

  return JSON.stringify([
    canonicalSet(c.roles),
    canonicalSet(c.permissions),
    canonicalSet(c.resources?.map((r) => JSON.stringify([r.type, r.id ?? null]))),
    // JSON.stringify(NaN) is 'null', which would equal an absent date
    expires !== null && Number.isNaN(expires) ? 'invalid' : expires,
    c.reason ?? null,
  ]);
};

/** `delegation`: it acts on behalf of another principal. `companions`: other identities speak in the same request. */
export type PrincipalRestriction = 'ceiling' | 'delegation' | 'impersonation' | 'companions';

/**
 * What makes a principal speak with other authority than its type and id alone; empty for a plain one. A caller that
 * cannot carry one of them must refuse the principal, not drop the field. A restriction added here goes into
 * `principalAuthority` too.
 */
export function principalRestrictions(p: Principal): PrincipalRestriction[] {
  const present: PrincipalRestriction[] = [];
  if (p.ceiling != null) present.push('ceiling');
  if (p.onBehalfOf != null) present.push('delegation');
  if (p.authn?.impersonator != null) present.push('impersonation');
  if (p.companions?.length) present.push('companions');
  return present;
}

/**
 * The parts of a key that must not be shared between two authorities of one identity: the principal's key, then every
 * restriction, null or '' where it has none. `delegateKey` writes the principal it acts for. Stored keys are made of
 * these parts, so their order and text must not change.
 */
export function principalAuthority(p: Principal, delegateKey: (delegate: Principal) => string): unknown[] {
  const impersonator = p.authn?.impersonator;
  return [
    principalKey(p),
    ceilingHash(p.ceiling),
    p.onBehalfOf ? delegateKey(p.onBehalfOf) : null,
    p.onBehalfOf ? (p.delegation ?? 'intersect') : null,
    impersonator ? principalKey(impersonator) : null,
    p.companions?.length ? p.companions.map(principalKey).sort() : null,
  ];
}
