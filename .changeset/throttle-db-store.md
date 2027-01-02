---
"@spinajs/throttle": minor
"@spinajs/authn": major
"@spinajs/authn-orm": major
---

`@spinajs/throttle/db`: a `ThrottleStore` in your SQL database. `DbThrottleStore` keeps growing waits and the windows of `@RateLimit` and `http.throttle` in the table `throttle`, shared by every process. `@spinajs/authn-orm` counts logins in it and imports it, so with that package loaded rate limits count in the database too. Set `throttle.service: 'MemoryThrottleStore'` to keep them in memory. While the database is down, a route with a limit answers an error; nothing passes uncounted.

To migrate an application with `@spinajs/authn-orm`:

- With a `ThrottleStore` of your own, set `throttle.service` to its name: there are two shared stores now, and the start stops until one is named.
- Rename `authn.audit.hashKey.secret` to `throttle.secret`: at least 32 characters, from a secret reference, the same value in every process. The boot refuses the old name, and `DbThrottleStore` does not start without the new one outside development and test.
- Run `npx spinajs migrate-up` before the new version starts: it creates the table `throttle`, and the boot refuses a pending migration. With `db.MigrationCheck` at `'warn'` or `'off'` and no table, every route with a rate limit fails, not only the login. `authn_throttle` is not used any more and stays until a later release drops it.
- Running waits start again once. While old and new processes run side by side in a deploy, they count apart.
- The model `AuthnThrottle` is gone; `DbThrottleStore` and the model `ThrottleRow` come from `@spinajs/throttle/db`. `DbThrottleStore` takes no options, the container builds it, and `purge()` and `rowKey(id)` are its methods: `DbAuthnThrottle.purge()` and `rowKey()` are removed.
- `DbAuthnThrottle` has no second constructor argument and no `createStore()` and `checkConfiguration()`. To change its rows, extend `AuthnThrottleRows` and override the property `Rows`.
