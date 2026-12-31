# @spinajs/authz-cache

For editing this package. Behaviour and API: [docs/authz-cache/README.md](../../docs/authz-cache/README.md); read
`packages/message-bus/CLAUDE.md` too. A mistake here keeps a revoked right in force in another process, or in cached
rows, without any error.

## Test

From `packages/authz-cache`, one file or one test; `db-message-transport.test.ts` uses SQLite, none needs a live
service:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.
`pair(wire)` of `test/support/node.ts` gives two processes that hear each other.

## Invariants

- **Subscribers of the publishing process hear a change once, so its own message is skipped** (`from`). The webhooks
  of `authz-http` and the access pushes to clients are subscribers: a second delivery is a second webhook call.
- **A gap is published with `super.publish()` and marked `local`.** Without the mark every process sends its webhooks
  "everything changed" after each reconnect.
- **A change travels as two sets of tags.** Other processes rebuild it from the `change:` tags only; the decision tags
  are for cached values. Reading both would apply each change twice.
- **When in doubt, a change concerns more.** A domain that is no domain name becomes `*`, and tags over the caps
  become the single tag `*`. Dropping the change instead would keep the old right.
- **`MessageBusCacheTags` covers what `changeBusTags()` sends.** A change carries only its own domain, so the value
  carries the whole lineage and `*`. It renders nothing when one domain of the lineage booted with another bus: cached
  rows would then outlive a revoked right.

## Where a change reaches further

- **The name `MessageBusChangeBus`** is a value of `authz.bus.service`, and `authz-orm` prints it
  (`src/lists/cache-read.ts`).
- **The tags are a wire format** between versions during a deployment, and applications tag values with
  `authzDecisionTag()` (`docs/authz-cache/recipes/02-cache-per-user-results.md`).
- **`invalidationTags` and `changeTagsField` of `@spinajs/authz`** decide what is sent; `authz-queue` applies the same
  caps.
