---
"@spinajs/authn-testing": major
---

`b64url`, `sha256hex` and `backoffDelayMs` are no longer exported: import `encodeB64url` and `sha256` from `@spinajs/util/crypto` and `backoffDelayMs` from `@spinajs/util`. The kit's fakes and helpers use the shared hashing, encoding, backoff and `sameRef` helpers instead of local copies; outputs are unchanged.
