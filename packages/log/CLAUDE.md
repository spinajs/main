# @spinajs/log

For editing this package. Behaviour and API: [docs/log/README.md](../../docs/log/README.md), one page per feature. Read
the page of the feature you change first. The contracts (`Log`, `LogTarget`, `LogFilter`, `Perf`, `BatchQueue`,
serializers) live in `packages/log-common` and are re-exported here.

About 60 packages depend on this one, and `logger.*` keys and target `type` names stand in the config files of apps.

## Test

From `packages/log`, one file or one test:
`npx ts-mocha --no-config -n loader=ts-node/esm -p tsconfig.json test/<file>.test.ts --grep "<name>" --exit --bail`.
Suite: `npm test`.

- Without `--no-config`, the `spec` glob of `.mocharc.json` adds the whole suite to the file you name.
- In tests import `../src/index.js`. `@spinajs/log` is the compiled copy in `lib/`; with both loaded, DI serves the
  classes of whichever came first.
- Loggers outlive `DI.clearCache()` and `DI.dispose()`: call `await Log.clearLoggers()` before each boot.
- `LogBotstrapper` installs handlers that end the process on an uncaught error, unless `process.env.TESTING` is set.

## Invariants

- **Import direction.** `configuration`, `fs`, `cli`, `internal-logger` and `log-common` load before this package and
  must never import it. A contract that one of them needs goes to `log-common`.
- **Loggers are process-wide, one per name, in `Log.Loggers`.** An implementation adds itself there in `resolve()`;
  otherwise it is rebuilt on every resolve and `Log.flushAll()` misses it. The factory asks the root container for
  `Configuration` and returns an `InternalLoggerProxy` until it is resolved.
- **The level is checked in two places.** Level methods call `isEnabled()`, which honours `setLevel()`. `write()` checks
  only the level windows of the targets, and entries replayed from the internal logger go straight to `write()`.
- **`MinLevel` and `CaptureCallsite` are derived from `Targets`.** Code that changes `Targets` on a live logger calls
  `recomputeGates()`, or calls that the new target wants are dropped before `write()`.
- **`write()` drops an entry whose `logger` variable is not its own name.** That is why `wrapWrite` removes `logger`,
  `level` and `message` from the fields of a call.
- **A throw in a logger-level filter reaches the code that logs.** Catch inside `apply()`. A throw in a target or a
  per-target filter becomes a rejected result of `write()` that nobody reads: the entry is lost for that target only.
- **All targets of a logger share one entry object.** A filter or target that changes `Variables` works on a copy. Only
  per-target filters get a copy from `write()`. `Variables.error` is already a plain record, never an `Error`.
- **A target may receive its own diagnostics.** It logs under a separate logger name and once per failure episode
  (`HasError`, `Overflowed` in `FileTarget`), or a dead sink feeds itself.
- **`FileTarget`: every append and rotation runs in `withWriteLock()`**, and `append()` must not reject: it puts a
  failed batch back with `requeueFront()`. `dispose()` relies on that.
- **Ship no `logger.filters` in `src/config/log.ts`.** The path is in `COMPOSED_CONFIG_ARRAYS`, so an app's filters are
  added to a shipped one and cannot remove it.

## Where a change reaches further

- **Browser entry:** `src/index.browser.ts` lists its exports by hand. Add a new target or filter there when it needs no
  `node:*` module. `log.ts` and `callsite.ts` are in both entries, so keep them free of `node:*` imports.
- **`context.ts` and `context.browser.ts` each hold a copy** of `scalarContext()` and its `Principal` and `Tenant`
  labels. Change both.
- **`LogContext` reads the `AsyncLocalStorage` DI singleton that `@spinajs/http` runs each action in.** The keys
  `requestId`, `perf`, `Tenant` and `Principal` are written by other packages.
- **Call shapes** (`wrapWrite`) are repeated in `createEntry()` of `packages/internal-logger/src/index.ts`.
- **`LOG` and `LOG_IMPLEMENTATION`** are also registered by `packages/electron/src/renderer.ts`.
