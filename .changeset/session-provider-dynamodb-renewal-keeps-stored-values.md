---
"@spinajs/session-provider-dynamodb": major
---

Renewing a session no longer overwrites a value that another request stored meanwhile. `DynamoDbSessionProvider.touch(session, only?)` supports the new optional parameter: it writes that one entry of `Data` and keeps every other entry as it is stored.

- When another request wrote the session first, `touch` reads the item again and repeats the write. After ten such writes in a row it throws `SessionWriteConflict`: `SessionIssuer.set()` passes it on, a renewal is skipped.
- A subclass that overrides `touch` must pass `only` on to `super.touch(session, only)`.
- **Breaking:** the protected method `expirationEquals()` is gone. Use `sameInstant` of `@spinajs/util`.
- During a rolling update processes with the old version still write all data. The change is complete once every process runs the new version.
