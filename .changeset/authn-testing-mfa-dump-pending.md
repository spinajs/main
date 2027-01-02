---
"@spinajs/authn-testing": patch
---

The case "the stored data never holds a raw recovery code" of `runMfaStoreConformance` is pending for a store without `dump()`. It passed without a check before.
