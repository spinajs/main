---
"@spinajs/authn-http": patch
---

`POST /auth/reauth` refuses an impersonation with `NoImpersonationPolicy`, and lets `AuthnService.reauthenticateSession` issue the session again. The answer stays 403 `impersonating`; its text is the one of the policy. An impersonation that sends a malformed body now gets this 403 too, where it got the 401 of a wrong password, and its requests do not count in the rate limit of the route.
