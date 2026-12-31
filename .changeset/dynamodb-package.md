---
"@spinajs/dynamodb": minor
---

New package `@spinajs/dynamodb`, for stores that keep their items in DynamoDB. `DynamoDbTables.ensure(client, { name, key, ttl })` creates a missing table with on-demand billing, waits while the table is being created, and turns on TTL. Several processes may call it at once. A table that is being changed is used at once, because DynamoDB serves it meanwhile.

`FakeDynamo` of `@spinajs/dynamodb/testing` is a `DynamoDBClient` that keeps one table in memory, for tests without AWS.
