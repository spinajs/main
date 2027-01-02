---
"@spinajs/authn-http": major
---

`@spinajs/authn-http` no longer exports `rateLimitSchema` and `DEFAULT_LOGOUT_CLEAR_SITE_DATA`. Import `rateLimitSchema` from `@spinajs/http`; the default of `authn.http.logout.clearSiteData` is in the configuration schema. The shipped bot checks set only `verifier`: the configuration holds no `action` for them, and the name of the check is sent, as before.
