---
"@spinajs/authn-session": patch
---

Uses the shared `sha256` and `sameInstant` helpers of `@spinajs/util` instead of local copies; session storage keys and handles are unchanged.
