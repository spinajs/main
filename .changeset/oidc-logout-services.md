---
"@spinajs/authn-oidc": patch
---

The back-channel logout and the redirect to the provider's logout write their own log lines through `@Logger`. A refused or failed back-channel logout is logged as `back-channel logout for <provider>: refused` or `failed`, with the error in the fields.
