---
"@spinajs/authn": minor
"@spinajs/authn-local": minor
---

A server that stops with `DI.dispose()` waits up to 10 seconds for the reset, invite and code mails on their way, and logs a warning when some may be lost. Before, with `authn.local.mail.delivery: 'inline'`, the mail of a request answered just before the stop was lost.

`PasswordService` extends `Service` of `@spinajs/di`, so the container disposes it. A class of your own that extends it may release its resources in `dispose()`, which returns a promise. A class that only `implements PasswordService` has to extend it now.
