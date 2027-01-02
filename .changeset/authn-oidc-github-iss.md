---
"@spinajs/authn-oidc": patch
---

Sign-in with the `github` preset works when GitHub sends the `iss` parameter on the callback (RFC 9207): it must be `https://<host>/login/oauth`. Before, every callback of this preset that carried `iss` was refused. A callback without `iss` works as before. `OidcEndpoints` gains the optional `issuer`.
