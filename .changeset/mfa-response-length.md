---
"@spinajs/authn-http": patch
---

`POST /auth/mfa/verify` and `POST /auth/mfa/step-up` take a `code` of up to 65536 characters. The answer of a security key is JSON text; with an RSA key (Windows Hello) or a long credential id it is longer than the 1024 characters allowed before, and the login failed.
