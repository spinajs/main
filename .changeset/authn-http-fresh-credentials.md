---
"@spinajs/authn-http": patch
---

`POST /user/mfa`, `/user/mfa/confirm`, `/user/mfa/recovery-codes`, `POST /user/passkeys/options`, `POST /user/passkeys` and `DELETE /user/passkeys/:id` ask an enrolled caller for a recent second factor with the policy `FreshMfaIfEnrolled`. Such a caller now gets 403 `fresh_mfa_required` before the body or the id is read, where a bad body answered 400 or 401 and a malformed passkey id 404 before, and the request no longer counts in the rate limit of the route (the delete has none), so a caller over that limit gets this 403 instead of 429.
