---
"@spinajs/authn-http": patch
---

The schema now fills `authn.http.hooks`, `authn.http.admin` (`basePath` defaults to `authn/admin/users`) and `authn.http.logout` when they are absent, and the code reads `authn.http.logout.clearSiteData`, `hooks.request`, `registration.notifyExisting` and the deprecated `csrf.enabled` / `csrf.allowedOrigins` as the schema typed them, without its own fallbacks.
