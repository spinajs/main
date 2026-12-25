---
"@spinajs/email": patch
---

`spinajs email-server` runs the worker for deferred mails. It resolves the filesystems and the mail service before it starts, sends the queued mails, and stops on `SIGINT` or `SIGTERM`. Before, it ended with a `TypeError`. List the mail transport, the queue transport and an ORM driver in `system.cli.imports`.
