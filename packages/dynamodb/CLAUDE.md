# @spinajs/dynamodb

For editing this package. Behaviour and API: [docs/dynamodb/README.md](../../docs/dynamodb/README.md).
`session-provider-dynamodb` and `email-verification-dynamodb` create their tables through `DynamoDbTables` and test
against `FakeDynamo`. A mistake here keeps an application from starting, or lets a wrong store pass its tests.

## Test

From `packages/dynamodb`, one file or one test; nothing reaches AWS:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- Pass a `FakeDynamo` to `ensure()`. A `new DynamoDBClient()` in a test takes the developer's own AWS credentials.

## Invariants

- **A step that another process did first is no error:** `ResourceInUseException` of `CreateTable`, "already enabled" of
  `UpdateTimeToLive`. Otherwise only one of several instances starts on a new table.
- **`ensure()` waits only for a table that is `CREATING`.** A table in another state, such as `UPDATING`, serves
  requests, and waiting for it would hold up a deployment.
- **A TTL setting that cannot be read, or is on another attribute, is a warning and stays.** The stores judge expiry
  themselves, so an application must not fail for it, and the attribute may belong to somebody else.
- **`FakeDynamo` throws on what it does not model**: a command, a comparator, a function. A filter it ignored would make
  a wrong query pass in every store. Exception: a comparison of a type other than `S` or `N` is false. Model a new one
  as the AWS API reference describes it, with a case in `test/fake-dynamo.test.ts`.
- **An `UpdateItem` without a condition creates a missing item in the fake too.** The stores' tests that a renewal does
  not bring back a deleted session rest on it.

## Where a change reaches further

- After a change, run the suites of both stores.
- **A new AWS command in `ensure()`** needs its IAM action in `docs/dynamodb/README.md` and in the recipes with a policy
  of `docs/session-provider-dynamodb` and `docs/email-verification-dynamodb`.
- **`@spinajs/dynamodb/testing` is published:** a change of `FakeDynamo` breaks tests of applications.
