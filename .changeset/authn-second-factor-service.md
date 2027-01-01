---
'@spinajs/authn': patch
---

`DefaultAuthnService` hands `completeMfa` and `stepUp` to an injected service of their own. Answers and audit events stay the same.
