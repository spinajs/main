import type { OidcAppPath, OidcAuthorizationParams, OidcClaimsMapping, OidcEndpoints, OidcPresetId, OidcProviderConfig, OidcSecretRef, OidcSigningAlgorithm, OidcStrategyName, OidcTokenEndpointAuth } from '../contracts.js';

/** One configured provider after defaults and presets; deep frozen. */
export interface OidcProviderOptions {
  readonly name: string;
  readonly strategy: OidcStrategyName;
  readonly preset: OidcPresetId | null;
  /** False for plain OAuth2 (GitHub): no ID token, no discovery. */
  readonly idToken: boolean;
  /** null for plain OAuth2. */
  readonly issuer: string | null;
  readonly issuerAliases: readonly string[];
  /** Fixed endpoints of plain OAuth2; null when discovery finds them. */
  readonly endpoints: OidcEndpoints | null;
  readonly clientId: string;
  readonly clientSecret: OidcSecretRef;
  readonly tokenEndpointAuth: OidcTokenEndpointAuth;
  /** null: the callback route on the request's origin. */
  readonly redirectUri: string | null;
  readonly scopes: readonly string[];
  readonly claims: OidcClaimsMapping;
  readonly algorithms: readonly OidcSigningAlgorithm[];
  readonly clockSkewSeconds: number;
  /** 'auto': fetch when the provider has a userinfo endpoint. */
  readonly userinfo: boolean | 'auto';
  readonly requiredClaims: Readonly<Record<string, string | number | boolean>>;
  readonly authorizationParams: OidcAuthorizationParams;
  readonly linking: { readonly jit: boolean; readonly byVerifiedEmail: boolean };
  readonly logout: { readonly storeIdToken: boolean; readonly postLogoutRedirectUri: string | null };
}

/** A provider as the schema leaves it: the defaults are filled in. */
export type ConfiguredProvider = OidcProviderConfig & {
  readonly clockSkewSeconds: number;
  readonly algorithms: readonly OidcSigningAlgorithm[];
  readonly requiredClaims: Readonly<Record<string, string | number | boolean>>;
  readonly authorizationParams: Readonly<Record<string, string>>;
  readonly linking: { readonly jit: boolean; readonly byVerifiedEmail: boolean };
  readonly logout: { readonly storeIdToken: boolean; readonly postLogoutRedirectUri?: string };
};

/** `authn.oidc` as the schema validates and defaults it. */
export interface ConfiguredOidc {
  readonly providers: Readonly<Record<string, ConfiguredProvider>>;
  readonly redirects: { readonly success: OidcAppPath; readonly failure: OidcAppPath };
}
