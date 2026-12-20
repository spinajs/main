import { CodedHttpException } from '@spinajs/exceptions';

import type { OidcGrantRefused } from '../token/refresh.js';

/** AADSTS65001: the user or admin has not consented. */
const CONSENT_CODES = new Set([65001]);

/** The provider says the user must act in a browser (consent, MFA, conditional access). */
export function consentNeeded(err: OidcGrantRefused): boolean {
  return err.error === 'interaction_required' || err.error === 'consent_required' || err.errorCodes.some((c) => CONSENT_CODES.has(c));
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
