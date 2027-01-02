---
"@spinajs/authn-oidc": major
---

`@spinajs/authn-oidc` exports what an app uses: the contracts, the configuration schema, its services, the rate limit decorators, the HTTP client, `mapClaims()`, `hasRequiredClaims()`, `DEFAULT_CLAIMS`, `flowCookie()` and `OIDC_ID_TOKEN_KEY`. The list is in `docs/authn-oidc/10-programmatic-api.md`.

Internal functions, constants and classes are not exported any more:

- `OidcDiscovery`, `OidcJwks`, `discoveryUrlOf`, `DISCOVERY_MAX_AGE_MS`, `DISCOVERY_RETRY_MS`, `JWKS_MAX_AGE_MS`, `JWKS_REFRESH_MS`: ask `OidcProviders.provider(name).endpoints(now)`.
- `newFlow`, `flowSecrets`, `encodeFlow`, `decodeFlow`, `flowIsLive`, `stateClaim`, `clearFlowCookie`, `flowCookieName`, `sessionBindingOf`, `codeChallengeOf`, `appPathOrNull`, `authorizationUrl`: `OidcProvider.begin()` gives the flow and the URL, `OidcLogin` does a whole route.
- `validateIdToken`, `atHashOf`, `rawClaims`, `readClaim`: `OidcProvider.complete()` does these steps.
- No replacement, values: `OIDC_PRESETS`, `GENERIC_PRESET`, `resolveIssuer`, `resolveEndpoints`, `AUTHN_OIDC_PROVIDER_SCHEMA`, `OIDC_RESERVED_PARAMS`, `OIDC_PROVIDER_NAME_PATTERN`, `OIDC_APP_PATH_PATTERN`, `OIDC_ENTRA_TENANT_PATTERN`, `OIDC_HOST_PATTERN`, `OIDC_SEGMENT_PATTERN`, `OIDC_FLOW_TTL_SECONDS`, `OIDC_FLOW_FUTURE_SKEW_SECONDS`, `OIDC_FLOW_COOKIE_BASE_NAME`, `OIDC_FLOW_COOKIE_MAX_LENGTH`, `OIDC_HTTP_TIMEOUT_MS`, `OIDC_HTTP_MAX_BODY_BYTES`, `AUTHN_OIDC_RATE_LIMITS`, `AUTHN_OIDC_SESSION_RATE_LIMITS`, `AUTHN_OIDC_RATE_LIMITED_ROUTES`, `OidcThrottledResponse`, `oidcThrottled`, `isNavigation`.
- No replacement, types: `ConfiguredOidc`, `ConfiguredProvider`, `OidcFlowMode`, `OidcFlowSecrets`, `AuthorizationRequest`, `IdTokenRules`, `IdTokenClaims`, `OidcProviderMetadata`, `JwksUriSource`.
