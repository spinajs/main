---
"@spinajs/session-provider-db": patch
---

`DbSessionStore` reads sessions from the primary connection. With `Replicas` on the session connection, `restore`, `touch`, `listBySubject`, the revocations and the clean-up of expired sessions read a replica, so while it was behind, a session that had ended could still be restored, a new one was not found, and the counts were too low. `touch` treats a stored `Expiration` it cannot read as expired, as `restore` does.
