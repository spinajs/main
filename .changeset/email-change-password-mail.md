---
"@spinajs/email": patch
"@spinajs/authn-local": patch
---

New password mail purpose `email-change`, sent to the address an account asked to move to. `EmailPasswordMailer` ships the template `authn/email-change.mjml` and the settings `email.password.email-change.subject` and `.template`. Nothing sends it yet.
