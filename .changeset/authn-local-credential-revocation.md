---
"@spinajs/authn-local": major
---

**Breaking:** one class, `CredentialRevocation`, ends the sessions and tokens of an identity after a set, a reset or an expiry of its password. `LocalPasswordService` and `LocalPasswordResetService` inject it as `Revocation`.

- A subclass that called or overrode `sessions()`, `tokens()`, `assertRevocable()` or `revokeTokensOf()` uses `this.Revocation`: `sessions()`, `assertRevocable()` and `revoke(id, ctx, actor)`, which ends the sessions and, under `authn.local.reset.revokeTokens`, the tokens.
- To change what ends with a password, register a subclass: `DI.register(MyRevocation).as(CredentialRevocation)`.
