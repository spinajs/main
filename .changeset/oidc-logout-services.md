---
"@spinajs/authn-oidc": patch
---

The back-channel logout and the redirect to the provider's logout write their own log lines through `@Logger`. A back-channel logout is logged as `back-channel logout for <provider>: refused`, with the error in the fields, or as `failed: <class of the error>`, without its message.
