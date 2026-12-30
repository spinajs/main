---
"@spinajs/authn-session": major
---

`decodeSessionData()` throws `InvalidArgument` for JSON that is not session data, such as `[]` or `{}`. Before, it answered an empty map, although its documentation said that it throws. `encodeSessionData()` never writes such a value, so only a row changed by hand or by other code is affected.

Text that is not JSON and a damaged tag throw the same `InvalidArgument` instead of a `SyntaxError` or `TypeError`. The error never quotes the stored content.

Update `@spinajs/session-provider-db` and `@spinajs/session-provider-redis` together with this package: without their new versions a request with such a stored session is answered with an error instead of a sign-out. A store of your own has to catch the error in `restore` and answer `null`.

Data that the driver has already parsed (a MySQL `json` column) is now decoded by the same code as text, with the same result. That form is for parsed JSON only: a live `Map`, or a `Buffer`, throws.
