---
"@spinajs/authn-keys": patch
---

`decodeB64url` and `encodeB64url` are now re-exported from `@spinajs/util/crypto` instead of local copies, and the ceiling check uses `isStringArray`; no behaviour change.
