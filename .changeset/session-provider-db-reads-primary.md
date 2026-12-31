---
"@spinajs/session-provider-db": patch
---

`DbSessionStore` reads sessions from the primary connection. With `Replicas` on the session connection, `restore`, `touch`, `listBySubject`, the revocations and the clean-up of expired sessions read a replica, so while it was behind, a session that had ended could still be restored, a new one was not found, and the counts were too low. `touch` no longer renews a session whose stored `Expiration` cannot be read as a datetime: it returns `false`, as for any other expired session.
