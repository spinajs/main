---
"@spinajs/authn-local": patch
---

Uses `hmacSha256` and `sha256` from `@spinajs/util/crypto` for the pepper input and the email-change purpose, and one shared `throwaway` ref; hashes are byte-identical, no behaviour change.
