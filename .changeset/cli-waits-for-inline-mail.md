---
"@spinajs/authn-local": patch
"@spinajs/users": patch
---

With `authn.local.mail.delivery: 'InlineAuthnMailDispatcher'`, `rbac:user-create` without a password and `authn:password-expire` now send their mails before the command ends. Before, `spinajs` exited first, so the invite and the reset mails were lost while the command reported success.
