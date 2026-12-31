---
"@spinajs/session-provider-dynamodb": major
---

`DynamoDbSessionProvider` reads its items with `StoredSessionReader` of `@spinajs/authn-session`, the shared rule for damaged rows. An item with an attribute that cannot be read is an expired session of its owner: `restore` answers `null`, and `deleteBySubject` deletes the item without counting it.

- A session whose `Data` cannot be read is no longer listed by `listBySubject`, and a revocation that deletes it no longer counts it. Before, both read it as a live session with an empty `Data`.
- A session whose `State` is missing or is not `active` or `pending` ends. Before, it was read as `pending`.
- An item without a readable `Creation` or `Expiration` is now logged too.
- The warning comes from the logger `session-store` instead of `dynamo-session-store`, with the variables `subject` and `fields`. Change a log rule or an alert that matches the old logger or text.

Breaking for a subclass: `toSession(item)` has no second parameter `lenient`, and `expirationOf()` and `instant()` are gone. Override `toSession(item)` to change what is read from an item. The new protected `Reader` holds the reader.
