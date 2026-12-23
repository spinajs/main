# @spinajs/fs-onedrive

For editing this package. Behaviour and API: [docs/fs-onedrive/README.md](../../docs/fs-onedrive/README.md). The
provider contract is in [packages/fs/CLAUDE.md](../fs/CLAUDE.md). A mistake here loses a user's file in a drive that
other people edit at the same time.

## Test

From `packages/fs-onedrive`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs.

- No test needs a server: `useFakeGraph()` (`test/support/boot.ts`) replaces `fetch` with a fake drive before each
  test. A new Graph request needs its answer in `test/support/fake-graph.ts`.
- To reach a protected member, add it to the subclass in `test/support/probe.ts`. The providers boot once per process,
  so a new provider entry goes into `boot.ts`.

## Invariants

- **Upload and monitor URLs go through `fetchPreauthenticated`, never the Graph client.** They answer 401 when a bearer
  token comes along.
- **An exclusive or guarded write uses an upload session.** `conflictBehavior: 'fail'` and `If-Match` are not
  guaranteed on a plain PUT. Zero bytes cannot use a session, so `store` checks first there; that case is not atomic.
- **A resent request may already have been carried out.** After `resent` an error is not a failure yet: `resumeOffset`
  asks the session, and `holds` compares the stored bytes.
- **`doMove` renames the replaced file aside** and deletes it only after the move is done; `recoverMove` gives it its
  name back. Send every change with the `eTag` read before it.
- **`doWriteStream` stages the body in `fs-temp`**, because Graph needs the size first. It emits `'close'` itself after
  the upload; keep `emitClose: false` and `autoDestroy: false`.
- **`isSameItem` reads `id` and `parentReference` from `stat().AdditionalData`**, also through a wrapper. Keep both in
  `STAT_FIELDS` and pass the Graph item on unchanged.
- **`fs-temp` is local**, and every staged or downloaded file is removed on success and on failure.

## Where a change reaches further

- Applications subclass `fsOneDrive`
  ([02-extending-the-provider](../../docs/fs-onedrive/02-extending-the-provider.md)): the helpers it lists are API.
