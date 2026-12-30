---
"@spinajs/session-provider-dynamodb": minor
---

The store reads the pages of a scan with `paginateScan` of the AWS SDK and recognises a failed condition by the error class of the SDK, instead of its own code for both.

`paginateScan` accepts only a `DynamoDBClient`. A subclass of the store whose `createClient()` returns another object behind a type cast, for example a hand-written fake, now fails with `Invalid client, expected instance of DynamoDBClient` when it lists or revokes sessions. Return a real client or a subclass of it; for tests there is `FakeDynamo` in `@spinajs/dynamodb/testing`. The client must come from the same installed copy of `@aws-sdk/client-dynamodb` as this package (`npm ls @aws-sdk/client-dynamodb` shows one version), or be built with `super.createClient()`.
