# @spinajs/configuration-fs-protocol

One class, `ConfigurationFsPathProtocol`, for `fs-path://` values. Behaviour:
[docs/configuration-fs-protocol/README.md](../../docs/configuration-fs-protocol/README.md). A mistake here breaks the
boot of every application that has such a value.

Test one file, from `packages/configuration-fs-protocol` (without `--no-config` the whole suite runs):
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/protocol.test.ts --grep "<name>" --bail`.

- **`getVar()` returns a `ConfigVar` and looks nothing up.** It runs while `Configuration` loads; `fsService` creates
  the providers after that.
- **The resolver never throws; it returns `null`.** `ConfigVar` caches only truthy values, so `null` is tried again on
  the next read, and a default given at the read or in the schema stands in for it. An exception would come out of every
  read of the key.
- **Log with `InternalLogger`.** The logger needs the configuration that is being loaded.
- **Take the contracts from `@spinajs/configuration-common`**, not from `@spinajs/configuration`.
- **Subclasses wrap the result of `super.getVar()`** (`fs-dir://` in
  [02-replacing-or-extending-the-protocol](../../docs/configuration-fs-protocol/02-replacing-or-extending-the-protocol.md))
  and call `get()` on it: it stays a `ConfigVar`, also for a malformed value.
