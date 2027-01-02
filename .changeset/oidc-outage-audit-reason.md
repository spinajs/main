---
"@spinajs/authn-oidc": major
---

The audit tells an outage from a refused OpenID Connect login. When the provider cannot be reached, answers an error, refuses the client credentials, or a store fails during the callback, the `login` or `reauth` event has the reason `strategy_error` and the class of the error in `data.error`. Before, these events had `invalid_credentials`, like a login that failed a check. A failed check, a token that does not verify and a code the token endpoint refuses keep `invalid_credentials`. The answer to the client does not change.

**Breaking:** the audit reason of an outage changes, and `OidcStrategy.verify` rejects for it. It answered `invalid_credentials` before. A filter or alert on `invalid_credentials` that should also count outages of the provider needs `strategy_error` too. Code that calls `verify` directly must handle the rejection; code that calls `AuthnService.authenticate` or `reauthenticate` gets the same answer as before.
