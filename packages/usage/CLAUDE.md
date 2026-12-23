# @spinajs/usage

For editing this package. Behaviour: [docs/usage/README.md](../../docs/usage/README.md).

Every application that resolves its configuration runs this code and contacts an outside service. Users decide from
the docs whether they allow it, so code and docs change together.

## Test

From `packages/usage`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- Never send a real event. Pass `transport` and `store` to every `runUsage` call, and set `SPINAJS_USAGE_DISABLED=1`
  for a script outside mocha that boots a `Configuration`.

## Invariants

- **No `@spinajs/*` dependency.** `@spinajs/configuration` imports this package.
- **The switches come before any work.** `runUsage` reads the store, then calls `disabledBy`, before it runs git, reads
  a `package.json`, prints or writes.
- **A store that cannot be read or written stops the send.** Without it an opt-out in `usage.json` and the 24 hour
  limit are unknown.
- **The notice is shown before the first send**, and `lastSent` is written before the request, so a failed request is
  not repeated on every start.
- **It never throws, blocks or keeps the process alive.** `reportUsage` runs once per process in the background and
  the transport unrefs its socket.
- **Path, host name and user name never leave the machine.** The path fallback in `projectId` is hashed with
  `pathSalt`, which is never sent.

## Where a change reaches further

- **A new field, switch or endpoint** goes into `docs/usage/README.md`, `docs/usage/recipes/`, this package's
  `README.md`, `USAGE_NOTICE` when the notice becomes incomplete, and the usage section of
  `docs/configuration/01-configuration-service.md`.
- **The caller is `FrameworkConfiguration.reportUsage`** in `packages/configuration/src/configuration.ts`; a new option
  in `UsageOptions` is filled in `usageOptions()` there.
