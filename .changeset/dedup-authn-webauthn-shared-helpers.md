---
"@spinajs/authn-webauthn": patch
---

Uses the shared `sha256`, `encodeB64url`, `randomToken`, `isIntInRange`, `isNonEmptyString` and `isValidDate` helpers of `@spinajs/util` instead of local copies; stored credential keys and challenges are unchanged, and a Date from another realm is now accepted where a store checks a date.
