import type {} from '@spinajs/hooks';
import type { AuthnContext, IdentityRef } from '@spinajs/authn/contracts';

/** `authn.logout.backchannel`: a validated logout token, before its sessions are revoked. Not refusable: the IdP ended the session. */
export interface AuthnLogoutBackchannelInput {
  /** The strategy name the sessions carry in `AuthnFacts.external.provider`, e.g. `oidc:corp`. */
  readonly provider: string;
  /** The IdP session id; absent when the token names only a subject, whose identity then loses every session. */
  readonly sid?: string;
  readonly ctx: AuthnContext;
}

/**
 * `authn.oidc.directory.consented`: an administrator who is a home member of the Entra directory `tid` signed in to this
 * application inside `actor`'s session. It does not prove that tenant-wide consent was granted. Refusable: a refusal
 * answers the uniform failure. Record what must not be lost in `before` (idempotently); an `after` failure is only logged.
 */
export interface AuthnOidcDirectoryConsentedInput {
  /** The provider name in authn.oidc.providers. */
  readonly provider: string;
  /** The directory, as the proof's ID token carries it (lower-case GUID). */
  readonly tid: string;
  /** The signed-in identity that started the flow. */
  readonly actor: IdentityRef;
  readonly ctx: AuthnContext;
  /** The Microsoft account that proved the directory: its subject `<tid>:<oid>`. It need not be linked to `actor`. */
  readonly admin: { readonly subject: string };
}

declare module '@spinajs/hooks' {
  interface HookActions {
    'authn.logout.backchannel': { input: AuthnLogoutBackchannelInput; output: void };
    'authn.oidc.directory.consented': { input: AuthnOidcDirectoryConsentedInput; output: void };
  }
}

/** The action name; a module that runs it imports this, which also brings the declaration above into its program. */
export const AUTHN_LOGOUT_BACKCHANNEL = 'authn.logout.backchannel';

export const AUTHN_OIDC_DIRECTORY_CONSENTED = 'authn.oidc.directory.consented';
