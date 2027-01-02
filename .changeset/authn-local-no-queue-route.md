---
"@spinajs/authn-local": major
---

**Breaking:** The package no longer ships the route of `AuthnMailJob` and the queue connection `authn-mail`, which dropped every job. The job goes to `queue.default` until your application routes it. An application with a real `queue.default` now gets these jobs there, also in development: run a consumer for them, or route `AuthnMailJob` to another connection. If you replaced the `authn-mail` connection with a real one, add the route to your `queue` configuration, or the mails go to your default connection:

```ts
routing: { AuthnMailJob: { connection: 'authn-mail' } },
```

`@spinajs/users` still refuses to boot outside development and test when that connection does not deliver.
