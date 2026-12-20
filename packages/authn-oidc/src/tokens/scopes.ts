import type { OidcPresetId } from '../contracts.js';

const GRAPH_PREFIX = 'https://graph.microsoft.com/';
const OIDC_ONLY = new Set(['openid', 'profile', 'email', 'offline_access']);

/** Entra answers Graph scopes lower-case and without the resource prefix; OIDC scopes grant no API access. */
export function normaliseScopes(preset: OidcPresetId | null, scopes: readonly string[]): string[] {
  const out = new Set<string>();
  for (const s of scopes) {
    let v = preset === 'entra' ? s.toLowerCase() : s;
    if (preset === 'entra' && v.startsWith(GRAPH_PREFIX)) v = v.slice(GRAPH_PREFIX.length);
    if (!OIDC_ONLY.has(v.toLowerCase())) out.add(v);
  }
  return [...out];
}

/** The wanted scopes, as asked, that the granted ones do not cover. */
export function missingScopes(preset: OidcPresetId | null, wanted: readonly string[], granted: readonly string[]): string[] {
  const have = new Set(normaliseScopes(preset, granted));
  return wanted.filter((w) => normaliseScopes(preset, [w]).some((n) => !have.has(n)));
}

/** Entra's v2 refresh grant may ask for more scopes of the same resource the user already consented to; others only narrow. */
export const widensOnRefresh = (preset: OidcPresetId | null): boolean => preset === 'entra';
