# @spinajs/internal-logger

Buffers log lines until `Configuration` is resolved, then replays them through the real logger. Read
[packages/log/CLAUDE.md](../log/CLAUDE.md) first; API:
[docs/internal-logger/README.md](../../docs/internal-logger/README.md).

Test, from `packages/internal-logger`:
`npx ts-mocha -p tsconfig.json test/internal-logger.test.ts --grep "<name>" --bail`.

- **When it is the right logger:** code that runs before `Configuration` is resolved, or a package that
  `@spinajs/configuration` or `@spinajs/log` depends on. Everything else uses `@Logger` of `@spinajs/log-common`.
- **It must not import `@spinajs/log` or `@spinajs/configuration`:** both depend on it. It reaches the logger through
  the `LOG` token and the abstract `Configuration` of `@spinajs/configuration-common`.
- **The logger name comes after the message:** `InternalLogger.warn(fields, template, name, ...args)`,
  `InternalLogger.warn(message, name, ...args)`. Swapped strings still compile.
- **There is no level check here,** and an entry goes to `write()` of the real logger, so `setLevel()` does not hold it
  back; the rules of the targets do.
- **State is static on `InternalLogger`,** one buffer per process, capped at `LogBufferLimit` with the oldest dropped.
  Assign it as `InternalLogger.LogBuffer`: through a subclass name it creates a second buffer.
- **`createEntry()` repeats the call shapes of `wrapWrite`** in `packages/log/src/log.ts`. Change both.
