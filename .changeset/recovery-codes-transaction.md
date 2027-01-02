---
"@spinajs/authn-orm": patch
---

New recovery codes replace the old ones in one transaction (`RecoveryCodeStore.issue`, stored by `DbRecoveryCodeStore`). When the new set could not be stored, the old one was already deleted and the user had no recovery code left.
