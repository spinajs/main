---
"@spinajs/authn-token": patch
---

`@spinajs/authn-token` depends on `@spinajs/log-common` instead of `@spinajs/log`: it only writes log lines. An application that relied on this package to bring `@spinajs/log` in lists `@spinajs/log` itself.
