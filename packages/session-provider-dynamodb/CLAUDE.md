# @spinajs/session-provider-dynamodb

For editing this package. Behaviour and API:
[docs/session-provider-dynamodb/README.md](../../docs/session-provider-dynamodb/README.md). A mistake here keeps a
session alive after its logout, ban or expiry.

## Test

From `packages/session-provider-dynamodb`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- Boot with `bootStore()` from `test/support.ts`. All boots share one `FakeDynamo` table: call `store.truncate()` first.
  The file also points AWS at a closed port, so a test that builds a real client by mistake reaches nobody's table.
- `FakeDynamo` of `@spinajs/dynamodb/testing` is more lenient than DynamoDB: it accepts an item over 400 KB and any
  table name. Check a new command against the AWS API reference, not only against the fake.
- A rule of the store contract is tested in `packages/authn-session/src/testing/`, which every store runs, not here.
- `test/session.test.ts` runs only with `DYNAMO_INTEGRATION=1`, against DynamoDB Local on port 8000, and empties the
  table `rbac_sessions` there.

## Invariants

- **Every `GetItem` and `Scan` sets `ConsistentRead: true`, and no lookup uses a global secondary index.** An index
  answers eventually consistent reads only: a ban would miss a session saved just before it.
- **`isExpired` decides whether a session lives, never the presence of the item.** DynamoDB deletes expired items up to
  days late.
- **`touch` writes with a conditional `UpdateItem`, never `PutItem`.** Without its condition the write creates a missing
  item, so a renewal would bring back a session that was just logged out. The condition also compares `Data` with the
  text that was read, or a renewal overwrites what another request stored.
- **`deleteAll()` ends after two scans in a row without a new session, not one.** A session that gets a new id while a
  scan reads its pages can be in neither page.
- **`delete` answers from `ReturnValues: 'ALL_OLD'`.** Of two parallel rotations the issuer keeps the one whose delete
  removed the item, so a second `true` lets both live.
- **`matching()` and `deleteMatching()` keep expired items.** A damaged item reads as an expired session of its owner,
  and a ban must delete it; `listBySubject` and the revocation loop `deleteAll()` judge expiry.
- **`toSession()` passes an optional attribute of the wrong type to `StoredSessionReader` as it is, never as
  `undefined`.** The reader takes `undefined` for an absent attribute, so the session would stay live while a revocation
  that filters on the attribute cannot find it. What a damaged item reads as is decided in `authn-session`.
- **`Expiration` is written in epoch seconds and never earlier than now** (`expirationTtl`). DynamoDB never deletes an
  item whose value is in milliseconds or more than five years in the past. The fraction keeps the exact instant, which
  the contract asks for.
- **A log line never holds a `SessionId` or stored `Data`.** The id is the key of a bearer credential.

## Where a change reaches further

- **Item attributes** are stored data: old items must still read. The schema table in docs page 01, the index sample in
  page 03 and the template in recipe 02 name them.
- **A new AWS command** needs its IAM action in recipe 02 and in the best practices of page 01; an application with the
  documented role otherwise fails at run time.
- **The protected methods** are overridden by the subclasses the docs show; a changed signature breaks applications.
- **Creating the table, its TTL and `FakeDynamo`** are in `packages/dynamodb`; read its `CLAUDE.md`.
