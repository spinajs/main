---
"@spinajs/authn-orm": patch
---

`DbSecretStore.redeem` no longer checks the expiry in Node before the claim. The claim itself compares it, as it did already, so a secret is refused from the same moment on.
