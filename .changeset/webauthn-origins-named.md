---
"@spinajs/authn-webauthn": patch
---

Without `authn.webauthn.origins` a passkey ceremony now fails at its start, and the error names the setting. `POST /user/passkeys/options` and `POST /auth/passkeys/challenge` answer 500 then, and the log has the message. Before, the browser ran the whole ceremony, a registration answered 400 `invalid_response` and a login the login failure, and nothing said why. An app that sets the origins of its site notices no change.
