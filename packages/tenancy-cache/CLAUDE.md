# @spinajs/tenancy-cache

For editing this package. Behaviour and API: [docs/tenancy-cache/README.md](../../docs/tenancy-cache/README.md); read
`packages/message-bus/CLAUDE.md` before changing `src/bus.ts`. A mistake in `src/scope.ts` gives one tenant the cached
value of another; one in `src/bus.ts` lets another process serve a suspended tenant.

## Test

From `packages/tenancy-cache`, one file or one test; none needs a live service:
`npx mocha --no-config -n loader=ts-node/esm --timeout 60000 test/<file>.test.ts --grep "<name>" --bail`.

## Invariants

- **A scope that cannot be read answers `null`, never `[]`.** `[]` is the space of calls without a tenant: a tenant's
  value stored there is read by everybody without a scope.
- **`resolve()` of the bus does not wait until the message bus listens.** The first tenant lookup of a process waits
  for this bus, so a transport that is down would hold every request. The first gap makes up for what was missed.
- **`publish()` tells the listeners of this process itself, before the message bus**, which waits for its members
  first and delivers nothing once it ended.
- **Its own message is not skipped.** The delivery after the commit drops a record that was read during the
  transaction.
- **A gap calls `deliver({})`, never `publish()`.** Sent as a message, each gap of one process would make all of them
  forget every tenant.

## Where a change reaches further

- **The class name `TenantCacheScope` and the segment `tenant:<id>` are parts of every stored key.** A change makes
  shared stores miss once; `docs/tenancy-cache` prints a key.
- **The tag `tenancy:registry:<id>`** is read by older versions during a deployment, and applications tag values with
  `tenantChangeTag()`.
- **Listeners of the bus do more than forget a record:** `tenancy-http` ends sockets, `tenancy-orm` closes
  connections. Each delivery makes them read the tenant again, and a change of all makes them read every tenant they
  hold.
