---
"@spinajs/authn-http": patch
---

The webhook listener, the CSRF guard, the socket session source and the session cookie helpers read `authn.webhooks` and `authn.session.cookie` with the defaults of their schemas instead of repeating them.
