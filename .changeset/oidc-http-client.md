---
"@spinajs/authn-oidc": major
---

`FetchOidcHttpClient` takes no constructor argument: whether it accepts `http:` comes from the app env only. In a subclass, override `allowsHttp()` instead. Its protected method `readCapped()` is gone.
