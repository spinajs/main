# @spinajs/authn-cache

For editing this package. Behaviour and API: [docs/authn-cache/README.md](../../docs/authn-cache/README.md); read
`packages/message-bus/CLAUDE.md` too. A mistake here lets another process accept a revoked token or key until its
cache TTL ends, without any error.

## Test

From `packages/authn-cache`, one file or one test; none needs a live service:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.
`pair(wire)` of `test/support/node.ts` gives two processes that hear each other.

## Invariants

- **`publish()` tells the listeners of this process itself, before the message bus.** The message bus waits for its
  members first and delivers nothing once it ended: this process would go on accepting what it just revoked.
- **Its own message is not skipped.** The delivery after the commit drops what was cached during the transaction. So a
  listener hears one change several times. `authz-cache` skips its own on purpose: do not make them alike.
- **A gap calls `super.publish()`, never `this.publish()`.** Sent as a message, each gap of one process would empty
  the caches of all of them.

## Where a change reaches further

- **The tags are a wire format.** Processes of an older version read them during a deployment, and applications tag
  cached values with `credentialBusTags()`.
- **`readCredentialBusTag()` is the inverse of `credentialTag` and `identityTag` in
  `packages/authn/src/contracts/credential-tags.ts`.** A new kind of `CredentialChange` needs both sides and a line in `tags.test.ts`:
  an unknown tag is ignored without a log.
