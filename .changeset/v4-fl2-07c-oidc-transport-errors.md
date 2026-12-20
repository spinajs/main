---
"@spinajs/authn-oidc": patch
---

A provider that cannot be reached, breaks the connection or does not answer in time is an `UnexpectedServerError` whose `cause` holds the name and the code of the failure, no longer the raw error of `fetch`, which can quote a header or hold bytes of the answer. An `OidcHttpClient` of an application should throw the same.
