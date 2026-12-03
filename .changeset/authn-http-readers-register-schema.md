---
"@spinajs/authn-http": patch
---

The two `@spinajs/authn-http` modules that read `authn.*` without loading its schema registration now load it when they load: the rate-limit decorators (`AuthnRateLimit`, `AuthnSessionRateLimit`, which read `authn.http.rateLimit`) and the `authn:check-config` command (which reads `authn.http.trustProxy`). A controller or command reached by a directory scan, in a process where the package root never loaded, reads those keys with their schema defaults and validation, as every other authn module already does.
