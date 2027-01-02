---
"@spinajs/authn-testing": major
---

`b64urlDecode`, `base32Decode`, `compactJws`, `sha256b64` and the type `C8ErrorCode` are no longer exported. Import `decodeB64url` and `base32Decode` from `@spinajs/util/crypto`: they answer `null` for bad input instead of throwing, and `base32Decode` takes upper case only. Write `sha256(data, 'buffer').toString('base64')` for `sha256b64`. Join the parts of a token with `.`. Use `JwsErrorCode` of `@spinajs/authn/contracts`. `totp()` throws a `RangeError` for a secret that is not base32, and still takes one in lower case.
