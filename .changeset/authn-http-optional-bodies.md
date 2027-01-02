---
"@spinajs/authn-http": patch
---

The MFA challenge, passkey challenge, token rotate and token update routes declare their body as an optional argument. They accept a request without a body as before.
