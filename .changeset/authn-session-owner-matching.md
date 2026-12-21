---
'@spinajs/authn-session': minor
'@spinajs/session-provider-db': patch
'@spinajs/session-provider-dynamodb': patch
'@spinajs/session-provider-redis': patch
---

`@spinajs/authn-session` exports its session owner rule: `belongsTo(session, subject, includeImpersonations?)`, `refMatches(a, b)` and the new `refFromKey(key)`, which reads a ref stored as `principalKey` text. The db, DynamoDB and Redis stores use them instead of their own copies, so every store revokes and lists the same sessions as `MemorySessionStore`.
