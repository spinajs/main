# @spinajs/email-verification-dynamodb

For editing this package. Behaviour and item layout:
[docs/email-verification-dynamodb/README.md](../../docs/email-verification-dynamodb/README.md). Read "Store rules" in
[the guide of email-verification](../email-verification/CLAUDE.md#store-rules) first. A mistake here damages a list, and
`loadLists()` then skips it with only a warning.

## Test

From `packages/email-verification-dynamodb`, one file or one test:
`npx mocha test/dynamodb-store.test.ts --grep "<name>" --bail`. No AWS access is needed. `FakeDynamo` is the file
`packages/session-provider-dynamodb/test/fake-dynamo.ts`: a change to it also affects that package. Use `fake.around`
to fail a command before or after it ran, or to put a second writer in between.

## Invariants

- **Add to the index before writing the version** (`settleSwap`). A node that sees the new version first misses a new
  source until the next write.
- **After an error on the manifest put, read the manifest before deciding.** The put may have landed. Unless DynamoDB
  refused the condition, keep the new chunks: deleting them can damage a live list.
- **An emptied source keeps its manifest and its index entry.** Removing them races a writer that creates it again.
- **Only verdicts are read without `ConsistentRead`.** A stale manifest points at deleted chunks and looks damaged.
- **A new DynamoDB command** needs its IAM action in the policy of recipe 02 and support in `FakeDynamo`. Roles made
  for `createTable: false` allow only `GetItem`, `PutItem` and `DeleteItem`.
- **The key `pk` and the TTL attribute `ExpiresAt`** are in tables that users created themselves.

## Old patterns

They break the rules of `using-di`, `using-log` and `using-testing`. Do not copy or extend them: the client and table
set-up inside the store (`session-provider-dynamodb` holds a version of the same code), names pasted into the text of
`Log.warn()`, and the patch of `createClient` on the prototype in `test/support.ts`.
