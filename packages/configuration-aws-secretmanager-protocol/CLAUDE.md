# @spinajs/configuration-aws-secretmanager-protocol

For editing this package. Behaviour and API:
[docs/configuration-aws-secretmanager-protocol/README.md](../../docs/configuration-aws-secretmanager-protocol/README.md).
The values that pass through here are passwords and keys.

## Test

From `packages/configuration-aws-secretmanager-protocol`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs.

- Never call AWS: stub `SecretsManagerClient.prototype.send` and `SSMClient.prototype.send`.
- The protocols and their caches outlive a `Configuration`: call `clearCache()` on each after every test.
- `src/index.ts` holds two NUL characters in the cache key, so tools can treat it as binary. Search it with `grep -a`.

## Invariants

- **Log the id, never the value**, and put no value into an error message: `resolveFallback` logs the message of the
  error, and `FrameworkConfiguration` logs the error itself.
- **`getVar()` rejects when a value cannot be read** and no `?default=` or `?optional=true` applies. The loader then
  refuses the whole configuration with an `InvalidConfiguration` that names the key, never the value. A value that is
  missing without an error is `''`, never `undefined`.
- **The cache holds the raw value**, before `#json.path`, base64 and fallback, so all keys of one secret share a fetch.
  The cache key names everything that changes the answer of AWS: a new request option goes into it.
- **`TtlCache` never stores a failure**, nor the result of a fetch that was running when `clear()` was called
  (`generation`).
- **`assignNested` skips `__proto__`, `constructor` and `prototype`**: parameter names come from the store.
- **`cacheTtl` is not an SDK option**: remove it, and any new option of ours, before the client is built.

## Where a change reaches further

- `utils.ts` is exported and used by custom protocols
  ([06-writing-a-custom-protocol](../../docs/configuration-aws-secretmanager-protocol/06-writing-a-custom-protocol.md)): a
  change to `parseAwsPath` or `resolveFallback` changes the syntax of their values too.
- Subclasses set `Client` or `cache` and override `fetchTree`; `getVar` must keep a `Client` that is already set.
