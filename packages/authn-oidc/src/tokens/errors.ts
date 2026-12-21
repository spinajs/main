import { CodedHttpException } from '@spinajs/exceptions';

import type { OidcGrantRefused } from '../token/refresh.js';

/**
 * Entra sends these under `invalid_grant` although the grant still lives: AADSTS65001 (no consent), AADSTS50076 (MFA
 * step-up), AADSTS50079 (MFA registration required).
 */
const INTERACTION_CODES = new Set([65001, 50076, 50079]);

/** The provider says the user must act in a browser (consent, MFA step-up); the stored grant is not revoked. */
export function consentNeeded(err: OidcGrantRefused): boolean {
  return err.error === 'interaction_required' || err.error === 'consent_required' || err.errorCodes.some((c) => INTERACTION_CODES.has(c));
}

export interface ConsentRequiredDetails {
  readonly consent_url: string;
  readonly provider: string;
  readonly missing_scopes: readonly string[];
}

/** The user must grant (or grant again) access at the provider. `@spinajs/http` answers it 409 with `details.consent_url`. */
export class ConsentRequired extends CodedHttpException<'consent_required', ConsentRequiredDetails> {
  constructor(
    public readonly provider: string,
    public readonly missingScopes: readonly string[],
    public readonly consentUrl: string,
  ) {
    super(409, 'consent_required', 'the user must grant access at the provider first', { consent_url: consentUrl, provider, missing_scopes: [...missingScopes] });
  }
}

/** The caller may not use anyone's provider tokens: impersonation, a service, an anonymous request. 403. */
export class ProviderTokensRefused extends CodedHttpException<'provider_tokens_refused'> {
  constructor(public readonly reason: string) {
    super(403, 'provider_tokens_refused', 'provider access is not available to this caller');
  }
}
