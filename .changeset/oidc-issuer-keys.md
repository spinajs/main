---
"@spinajs/authn-oidc": minor
---

The signing keys of a provider are kept by `IssuerKeys` of `@spinajs/authn`.

- While the provider does not answer, its last key set stays in use until it is 24 hours old. Before, it stayed in use without an end. After 24 hours a login fails with the audit reason `strategy_error`, and a logout token is refused, until the provider answers again. Each failed load of the key set writes one warning, at most one a minute.
- A token that names a known key whose type, curve or `alg` does not fit its algorithm loads the key set again, at most once a minute. Before, it was refused without a load.
- The log message of a refused token starts with `authn-oidc: token refused:`, for the ID token and the logout token alike.
