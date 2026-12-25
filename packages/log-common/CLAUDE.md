# @spinajs/log-common

The contracts of the logging stack. Read [packages/log/CLAUDE.md](../log/CLAUDE.md) first; API:
[docs/log-common/README.md](../../docs/log-common/README.md). Only what is specific to this package is here.

Test, from `packages/log-common`:
`npx ts-mocha --no-config -n loader=ts-node/esm -p tsconfig.json test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs.

- **Source stays browser-safe and at the bottom.** Of the `@spinajs/*` packages import only `@spinajs/di`: no `node:*`,
  no `@spinajs/util`. What needs Node comes in through a seam that `@spinajs/log` fills: `setLogContextProvider()`,
  `setPerfScopeBackend()`.
- **A hook must not break the log call.** Calls to serializers, the context provider and perf sinks sit in a `try`
  block; guard a new hook the same way.
- **`Perf` keeps its sink list after the first measurement.** A test that registers a `PerfSink` calls
  `Perf.refreshSinks()`.
- **A new abstract member on `Log`** must be implemented in `FrameworkLogger` (`packages/log`), `InternalLoggerProxy`
  (`packages/internal-logger`) and `ElectronRendererLogger` (`packages/electron`). A member with a harmless default, as
  `addTarget()` has, does not break custom loggers of apps.
- **`@Logger` is read by name** in `packages/compiler/src/extractors/injections.ts`. Rename or add such a decorator in
  both places.
- **`renderValue()` escapes `$` in field values,** for a target of an application that formats a finished message again.
  The text targets of SpinaJS expand their layout only; keep the escape anyway.
