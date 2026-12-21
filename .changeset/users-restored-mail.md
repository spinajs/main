---
"@spinajs/users": minor
---

`restoreUser()` mails the owner that the account is back, as every other lifecycle action does: the new `users.email.restored` entry (`./user-restored-email-template.pug`, subject `Account restored`), sent by `UserLifecycleMailHook` after `users.restore`. An application with its own mail templates adds that file to its template folder, or sets `users.email.restored.enabled` to `false`.
