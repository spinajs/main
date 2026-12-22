---
"@spinajs/authn-keys": major
---

`decodeB64url` and `encodeB64url` are no longer exported: import them from `@spinajs/util/crypto`, which decodes by the same strict rules. The ceiling check uses `isStringArray`; no behaviour change.
