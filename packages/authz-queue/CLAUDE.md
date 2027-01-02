# @spinajs/authz-queue

For editing this package. Behaviour and API: [docs/authz-queue/README.md](../../docs/authz-queue/README.md). Read
[docs/queue/06-message-hooks](../../docs/queue/06-message-hooks.md) before changing the hook. A mistake here runs a job
with more rights than its emitter had, or keeps a revoked right alive on another node.

## Test

From `packages/authz-queue`, one file or one test: `npx mocha --no-config --extension ts
--node-option experimental-specifier-resolution=node --node-option loader=ts-node/esm test/<file>.test.ts
--grep "<name>" --bail`.
No live service is needed.

- `test/entry.test.ts` and `test/config-defaults.test.ts` run the compiled `lib/`: build this package first.
- The import makes `QueueChangeBus` the bus of every domain. A test that boots a host without a queue sets
  `authz.bus.service` to `InProcessChangeBus`.

## Invariants

- **`beforeEmit` deletes `Initiator` first.** Only the ambient principal may be named; a caller's value is forged.
- **The hook has order -50**, so its stamp comes after every hook of a higher order, whatever the import order.
- **What the stamp cannot carry means no stamp.** Leaving a field of the principal out widens the job's rights, so a new
  field of `Principal` that narrows them belongs in that condition.
- **A malformed ceiling becomes deny-all**, never no ceiling. `reviveCeiling()` does not repair one.
- **Every handler runs in `runAs()`, also an unattended one.** A consumer inside the emitter's async context would
  otherwise inherit its principal.
- **`access` needs a definite allow.** No row is loaded here, so a conditional one would run the job for every record.
- **An unknown `authz.queue.domain` throws**, it never falls back to `root`. An unknown `systemTask` value refuses.
- **The main entry loads neither authz-orm nor `src/job/`.** Whatever needs the job table goes behind `./jobs`.
- **The `job:read` grant is a `ConfigurationSource`, not a file in `src/config/`.** Files there load in every app that
  has the package installed.
- **`Initiator` and `AuthzChangeEvent` are wire formats.** During a deployment old and new nodes read each other's
  messages: add optional fields only, and validate every field on receipt.
- **`publish()` and `subscribe()` on a disposed bus fail loudly.** A silent one leaves other nodes, or this one, stale.

## Where a change reaches further

- `Initiator`: `@spinajs/queue` keeps `InitiatorType` and `InitiatorId` in `queue_jobs`. They decide who owns a
  job, and a redelivery with another initiator is dropped.
- `src/api.ts` is frozen: ask first, then `npm run build` and `node scripts/api-snapshot.mjs --update` from the root.
- `InitiatorPrincipalFactory`: `UserInitiatorPrincipalFactory` in `packages/users/src/queue`. It also calls
  `reviveCeiling()` and builds a `StampedInitiatorPrincipalFactory` with `{ warn: false }`.
- The import alone changes the bus of an application that only wants the hook: `authz.bus.service` has no default, and
  the last registered class wins. Say so wherever the docs tell to import this package.
- `MessageBusChangeBus` in `packages/authz-cache/src/bus.ts` carries the same change over `@spinajs/message-bus`. Both
  keep the caps of `changeTagsField`.

## Old patterns

They are being replaced. Do not copy or extend them; `using-di` and `using-log` have the rules:

- `QueueChangeBus` goes in 4.0. The bus between processes is `MessageBusChangeBus` of `authz-cache`. For another way to
  carry a change write a `MessageTransport` (`docs/message-bus/02-transports.md`), not a second bus.
- `engineLog()`: use a `@Logger` property. `@spinajs/log-common` may be added to the dependencies.
- The `undeclared` set in `hook/hook.ts` and the `warned` flag in `hook/initiator.ts`: use `log.warnOnce()`.

## Stays as it is

- `isPlain()` in `hook/hook.ts` is not `isStrictPlainObject()` of `@spinajs/util`: that one also accepts an object
  without a prototype, and the hook stamps such a ceiling as deny-all.
