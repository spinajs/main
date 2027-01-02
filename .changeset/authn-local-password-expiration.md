---
"@spinajs/authn": major
"@spinajs/authn-local": major
"@spinajs/users": patch
---

**Breaking:** `PasswordExpirationJob` of `@spinajs/authn-local` is called `PasswordExpiration`: it is no job of the queue, it runs when it is called.

- A `PasswordResetService` of your own implements `assertInviteLinkUrl()`, which throws when `inviteLink()` has no page to link to. `create()` of `@spinajs/users` asks it before it writes the account, whatever class is registered.
- `authn:password-expire` warns once, not twice, when no `PasswordAgeSource` is registered.
