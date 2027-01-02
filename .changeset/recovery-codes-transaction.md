---
"@spinajs/authn-orm": patch
---

`DbMfaStore.replaceRecoveryCodes` replaces the codes in one transaction. When the new set could not be stored, the old one was already deleted and the user had no recovery code left.
