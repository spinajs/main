import type { OidcProvider } from '../provider.js';

/** The one reader of a provider's client secret for the grants after login, so a secret that changes over time changes here only. */
export async function clientSecretOf(provider: OidcProvider, _now: Date): Promise<string> {
  return provider.options.clientSecret.secret;
}
