---
"@spinajs/authn": patch
"@spinajs/authn-local": patch
---

An identity can move to a new address only after that address confirms it. New contract `IdentityAddressChange` (`pending(id)`, `confirm(id, address, at)`) and optional `PasswordService.requestAddressChange(id, ctx)`, which mails a single-use link to the pending address. `redeemVerification()`, and with it `POST /auth/verify`, confirms the change. An application with its own `PasswordMailer` must handle the new mail purpose `email-change`. A subclass of `LocalPasswordService` that overrides `issueFor()` gets the recipient's address as a fourth argument.
