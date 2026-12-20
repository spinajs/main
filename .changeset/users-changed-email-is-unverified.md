---
"@spinajs/users": patch
"@spinajs/users-http": patch
---

A changed email address is unverified. `updateUser()` now clears `EmailVerifiedAt` when `Email` changes, unless the same patch sets it for that address, and voids the verify, reset and invite links and the email code mailed to the old address. Before, the new address inherited the verified mark, and a verify link of the old address could mark the new one. After fixing the address of an invited account, send the invite again. The old address gets the new lifecycle mail `users.email.emailChanged` (on by default, template `user-email-changed-template.pug`: copy it into your template filesystem, or set `enabled: false`). `User.EmailVerifiedAt` is typed `DateTime | null`. `PATCH /users/:uuid` requests a verify link for the new address when the old one was verified or `authn.login.requireVerifiedAddress` is on, and puts the verified mark back with the address when the role change fails. That request is throttled per account: a second change within a minute mails no link and logs a warning. New `voidMailedSecrets(user)`, for code that writes `Email` without `updateUser()`.
