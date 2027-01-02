# util recipes

Task-first guides to `@spinajs/util`: validating settings, calling unreliable services, bounded concurrency, login throttling, caching, graceful shutdown, tokens and stored secrets.

| Recipe | Use it when |
| --- | --- |
| [Validate settings and input at startup](01-validate-settings-at-startup.md) | Environment variables or request input must be typed, checked and reported by field |
| [Call an unreliable service with retries, timeouts and a circuit breaker](02-call-an-unreliable-service.md) | A remote API times out, answers 503 or goes down for minutes |
| [Process many items without overloading a dependency](03-bounded-concurrency.md) | A job or several callers hit a rate-limited API or database with many items |
| [Slow down password guessing per account and IP](04-slow-down-password-guessing.md) | Login, reset or sign-up endpoints must slow down repeated failures |
| [Cache and de-duplicate slow async lookups](05-cache-slow-lookups.md) | The same remote data is read often, or a reloaded document must survive an outage of its source |
| [Shut down without losing work](06-shut-down-gracefully.md) | The process must close the server, finish background work and close connections on `SIGTERM` |
| [Issue and verify API keys and signed links](07-issue-and-verify-tokens.md) | Clients need API keys, or links must carry data nobody can forge |
| [Keep a secret in a table](08-keep-a-secret-in-a-table.md) | A credential must be stored encrypted, read back, and survive a change of the key |
