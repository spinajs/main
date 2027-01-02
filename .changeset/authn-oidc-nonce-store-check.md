---
"@spinajs/authn-oidc": major
---

A process with a provider in `authn.oidc.providers` and no registered `NonceStore` no longer starts: it throws an `InvalidOption` that names the provider and `DbNonceStore` of `@spinajs/authn-orm`. Until now it started, and every callback, which claims its state in that store, failed without naming the cause. This also stops a process that worked because it never serves a callback, such as a worker with the web server's configuration or an app that uses only the logout redirect. Without a configured provider none is needed.

Migration: add `import '@spinajs/authn-orm'` to the entry of every process that has a provider configured, or register your own store with `DI.register(MyNonceStore).as(NonceStore)`.
