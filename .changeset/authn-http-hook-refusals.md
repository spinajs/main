---
"@spinajs/authn-http": patch
---

The MFA enrolment, passkey and token routes answer a refusing action hook through `@OnError` instead of a `catch` in each action. Status and body stay the same. The action throws now, so an `onAfter` of a middleware sees `ctx.error`, and the route span of a refused hook is marked as an error.
