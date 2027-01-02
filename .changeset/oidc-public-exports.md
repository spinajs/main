---
"@spinajs/authn-oidc": major
---

`@spinajs/authn-oidc` exports what an app uses: the contracts, the configuration schema, its services, the rate limit decorators, the HTTP client, `mapClaims()`, `hasRequiredClaims()`, `DEFAULT_CLAIMS`, `flowCookie()` and `OIDC_ID_TOKEN_KEY`. The list is in `docs/authn-oidc/10-programmatic-api.md`.

Internal functions, constants and classes are not exported any more:

- `OidcDiscovery` and `OidcJwks` with their constants: ask `OidcProviders.provider(name).endpoints(now)`.
- `newFlow`, `authorizationUrl`, `encodeFlow` and the other functions of the flow cookie: `OidcProvider.begin()` gives the flow and the URL, `OidcLogin` does a whole route.
- `validateIdToken`, `rawClaims`, `readClaim`: `OidcProvider.complete()` does these steps.
- `OIDC_PRESETS`, `GENERIC_PRESET`, `resolveIssuer`, `resolveEndpoints`, the patterns and the defaults of the schema, `OidcThrottledResponse`, `oidcThrottled`, `isNavigation`: no replacement.
