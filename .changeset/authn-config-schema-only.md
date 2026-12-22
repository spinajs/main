---
"@spinajs/authn": patch
---

authn reads its configured throttle, MFA policy, linking, login and impersonation values as the schema validated and defaulted them, without its own type and range checks; `authn.webhooks` defaults to `[]`; `authn:check-config` leaves the type of `http.cookie.secret` and `http.cors.origins` to the http schema.
