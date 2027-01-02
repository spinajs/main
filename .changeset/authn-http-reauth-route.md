---
"@spinajs/authn-http": patch
---

`POST /auth/reauth` refuses an impersonation with `NoImpersonationPolicy`, and lets `AuthnService.reauthenticateSession` issue the session again. An impersonation still gets 403 `impersonating`, and three things change for it: `detail` is the text of the policy, the 403 comes before the body is checked (a malformed body got the 401 of a wrong password), and the request no longer counts in the rate limit of the route.
