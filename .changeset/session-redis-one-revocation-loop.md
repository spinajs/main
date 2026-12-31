---
"@spinajs/session-provider-redis": major
---

`RedisSessionStore` ends and lists sessions 1,000 at a time, so a revocation over several hundred thousand live sessions no longer runs out of memory. A revocation of more than 1,000 sessions is therefore no longer one transaction: when Redis fails in between, it throws and the finished part stays ended; call it again for the rest.

Breaking for subclasses:

- The protected `lookup` has other parameters. It gets the ids it reads, each with the sets it was found in, instead of a subject: `lookup(subject, includeImpersonations, accept)` is now `lookup([{ id, sets }])`, and the answer has no `ids`.
- `deleteIndexed` is gone. All revocations now ask `indexSetsOf()` whether a session belongs to a set. A store that adds a set there ends its sessions with the protected `revoke([{ key, role }])`: `this.deleteIndexed(key, keyOf, value)` is now `this.revoke([{ key, role }])`, with the `role` the set has in `indexSetsOf()`.
