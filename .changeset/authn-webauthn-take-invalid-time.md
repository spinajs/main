---
"@spinajs/authn-webauthn": patch
---

`take` of both challenge stores, called with a time that is no valid date, resolves `null` and uses the challenge up. The memory store kept the challenge, and the ORM store threw.
