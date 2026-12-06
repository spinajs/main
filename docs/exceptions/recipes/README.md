# exceptions recipes

Task-first guides to `@spinajs/exceptions`: throwing the class that answers the right status, domain exceptions, stable error codes for API clients, custom HTTP statuses and handling caught values of unknown type.

| Recipe | Use it when |
| --- | --- |
| [Throw an exception that answers the right HTTP status](01-throw-the-right-exception.md) | A service refuses or misses something and the HTTP layer, a job and a CLI command must each react to it |
| [Name your failures with domain exceptions](02-domain-exceptions.md) | Clients or callers must tell two failures of the same kind apart, or the error carries server-only context |
| [Give API clients stable error codes](03-stable-error-codes.md) | A public API documents error codes and the status differs per code |
| [Map an exception to an HTTP status of its own](04-custom-http-status.md) | You need a 429, 503 or another status no shipped class gives, or want to change a shipped one |
| [Log and test caught errors of unknown type](05-handle-unknown-errors.md) | A generic runner catches anything, a log must not leak messages, or `instanceof` fails across package copies |
