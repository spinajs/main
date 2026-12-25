---
'@spinajs/reflection': major
---

`@ResolveFromFiles` and `resolveListed` start all listed classes together, with a directory scan and with a manifest. With a manifest they were resolved one after the other, so slow `AsyncService` classes added up. A scan now imports every file before it resolves the first class: when a file cannot be loaded, no service has been started.

Migration: a listed class that needs another one to be ready first gets it with `@Autoinject()`, or resolves it in its own `resolve()`. Do not rely on its place in the list.
