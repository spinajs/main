---
"@spinajs/authn-http": patch
---

The rate-limit decorators of `@spinajs/authn-http` (`AuthnRateLimit`, `AuthnSessionRateLimit`, which read `authn.http.rateLimit`) now load the package's schema registration when their module loads. A controller reached by a directory scan, in a process where the package root never loaded, reads those keys with their schema defaults and validation, as every other authn module already does. The `authn:check-config` command module also imports `@spinajs/authn/register-schema` at load, so authn's schema-reach contract sees it; the command already loaded the registrations before its reads, so its output does not change.
