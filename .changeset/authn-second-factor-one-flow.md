---
'@spinajs/authn': patch
---

`completeMfa` and `stepUp` of `DefaultAuthnService` share one flow. Answers and audit events stay the same.
