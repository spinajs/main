---
"@spinajs/email": patch
---

A mail is sent, or queued, also in a process that did not resolve `fsService`. `rbac:user-create`, `rbac:user-activate`, `rbac:user-ban` and `rbac:user-delete` reported success and lost their mail, because nothing in a `spinajs` run starts the file systems the mail senders look up. The senders start them now. One provider of `fs.providers` that cannot start, such as one whose package the command does not import, fails them all. With `email.templateFs` set the command then still loses its mail with a warning: import that package in the file named by `system.cli.imports`. With `email.templateFs: ''` only a warning is logged, and mails without files are sent and queued as before; `email-server` still does not start then.
