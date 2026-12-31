---
"@spinajs/authn-orm": patch
---

Uses `sha256` and `parseKeyMaterial` from `@spinajs/util/crypto` for the stored secret hashes and the MFA encryption key parsing; stored hashes, accepted key texts and key ids are unchanged.
