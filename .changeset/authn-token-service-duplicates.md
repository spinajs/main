---
"@spinajs/authn-token": major
---

`DbTokenService` no longer checks the sizes of `authn.token.prefix` and `authn.token.length` at each `create` and `rotate`, and `SecureRandomTokenProvider` no longer checks them either: `TokenStrategy` does it at boot. A process without the strategy, such as the CLI, now answers a token over 1024 characters with `UnexpectedServerError` instead of `InvalidOption`; it still stores nothing. The protected `DbTokenService.checkFormat()` is gone.
