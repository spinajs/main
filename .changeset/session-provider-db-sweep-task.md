---
"@spinajs/session-provider-db": minor
---

`authn.session.db.cleanupInterval: 0` turns the sweep timer of `DbSessionStore` off, for an application that deletes expired sessions from its own job. Before, the schema refused `0`, and the application had to subclass the store with an empty `resolve()`. The default stays a sweep every 10 minutes in each instance.
