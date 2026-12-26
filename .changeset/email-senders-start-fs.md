---
"@spinajs/email": patch
---

A mail is sent, or queued, also in a process that did not resolve `fsService`. `rbac:user-create`, `rbac:user-activate`, `rbac:user-ban` and `rbac:user-delete` reported success and lost their mail, because nothing in a `spinajs` run starts the file systems the mail senders look up. The senders start them now. All providers of `fs.providers` start, or none: a command that does not import the package of one of them loses its mail with a warning, now also with `email.templateFs: ''`. Import that package in the file named by `system.cli.imports`.
