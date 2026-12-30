# @spinajs/session-provider-dynamodb

For editing this package. Behaviour and API:
[docs/session-provider-dynamodb/README.md](../../docs/session-provider-dynamodb/README.md). A mistake here keeps a
session alive after its logout, ban or expiry.

## Test

From `packages/session-provider-dynamodb`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- Boot with `bootStore()` from `test/support.ts`. All boots share one `FakeDynamo` table: call `store.truncate()` first.
- `FakeDynamo` of `@spinajs/dynamodb/testing` is more lenient than DynamoDB: it accepts an item over 400 KB, and its
  table is `CREATING` only when a test sets `tableStatus`. Check a new command against the AWS API reference, not only
  against the fake.
- `test/session.test.ts` runs only with `DYNAMO_INTEGRATION=1`, against DynamoDB Local on port 8000, and empties the
  table `rbac_sessions` there.

## Invariants

- **Every `GetItem` and `Scan` sets `ConsistentRead: true`, and no lookup uses a global secondary index.** An index
  answers eventually consistent reads only: a ban would miss a session saved just before it.
- **`isExpired` decides whether a session lives, never the presence of the item.** DynamoDB deletes expired items up to
  days late.
- **`touch` writes with a conditional `UpdateItem`, never `PutItem`.** Without its condition the write creates a missing
  item, so a renewal would bring back a session that was just logged out.
- **`matchesView()` refuses an item whose stored `ImpersonatorId` or `ExternalKey` is not the view's.** The condition
  compares with the item as read, so it does not catch that: the write would land and `touch` answer `true`.
- **`matching()` and `deleteMatching()` keep expired items.** A damaged item reads as an expired session of its owner, and
  a ban must delete it; `listBySubject` and the revocation loop `deleteAll()` judge expiry.
- **`toSession()` passes an optional attribute of the wrong type to `StoredSessionReader` as it is, never as
  `undefined`.** The reader takes `undefined` for an absent attribute, so the session would stay live while a revocation
  that filters on the attribute cannot find it. What a damaged item reads as is decided in `@spinajs/authn-session`.
- **`Expiration` is written in epoch seconds, today with a fraction, and never earlier than now** (`expirationTtl`; the
  contract keeps the exact instant). DynamoDB never deletes an item
  whose value is in milliseconds or more than five years in the past.
- **Log lines name the principal, never the `SessionId` or a decoder's message**, which can quote the stored `Data`.

## Where a change reaches further

- **Item attributes** are stored data: old items must still read. The schema table in docs page 01, the index sample in
  page 03 and the template in recipe 02 name them.
- **A new AWS command** needs its IAM action in recipe 02 and in the best practices of page 01; an application with the
  documented role otherwise fails at run time.
- **The protected methods** are overridden by the subclasses the docs show; a changed signature breaks applications.
- **`FakeDynamo`** lives in `packages/dynamodb/src/testing/` and also serves the tests of `email-verification-dynamodb`:
  build that package and run both suites after changing it.
- **The conformance suite** is `packages/authn-session/src/testing/`, shared with the memory, db and redis stores. Tests load
  it from `lib/`: rebuild `authn-session` after changing it. A rule of the contract is tested there, not here.
