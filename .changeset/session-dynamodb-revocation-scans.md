---
"@spinajs/session-provider-dynamodb": patch
---

`deleteBySubject`, `deleteByExternalKey` and `deleteByTenant` of the DynamoDB session store also end a session that gets a new id while the call reads the table. They now stop after two scans in a row that find nothing new, so a revocation reads the table once more than before.

They delete through `delete()`: a subclass that overrides `delete()` now also has its override called for every session a revocation ends. If the override throws, the revocation stops with that error and the sessions it has not reached stay live; an override must remove the item, and handle the errors of its own extra work.
