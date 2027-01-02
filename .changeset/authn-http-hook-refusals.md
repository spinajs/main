---
"@spinajs/authn-http": patch
---

The MFA enrolment, passkey and token routes answer a refusing action hook through `@OnError` instead of a `catch` in each action. Status and body stay the same.
