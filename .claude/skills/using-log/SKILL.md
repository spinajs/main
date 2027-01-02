---
name: using-log
description: Use when a package writes log lines, adds a log target or filter, needs request or job context on log lines, measures time, logs secrets or user input, or logs before Configuration is resolved.
---

# Logging from another package

For editing the logging packages, read `packages/log/CLAUDE.md` instead. First pick the import:

| Your code | Import |
| --- | --- |
| Only logs, measures, or ships a target or filter | `@spinajs/log-common`; `@spinajs/log` in `devDependencies` for tests |
| Needs `LogContext`, `@Measure` or a shipped target class | `@spinajs/log` |
| Runs before `Configuration` is resolved, or `configuration` or `log` depends on it | `InternalLogger` of `@spinajs/internal-logger` |
| Is `di`, `util` or `exceptions` | `console.warn` or `process.emitWarning` |

| Need | Mechanism | Page in `docs/` |
| --- | --- | --- |
| Log from a class | `@Logger("area.part") protected Log!: Log;` (no initializer) | `log-common/recipes/01-log-from-a-library.md` |
| A warning once per process | `log.warnOnce(key, ...)` | `log-common/01-logger-contract.md` |
| Fewer lines from a noisy logger | `RateLimitFilter` and others in config, no code | `log/recipes/05-control-noisy-logs.md` |
| Fields on every line of a job or request | `LogContext.with(fields, fn)` | `log/12-async-context-and-tracing.md` |
| Time or count something | `Perf.measure`, `Perf.start`, `Perf.count`, `@Measure` | `log/15-performance-measurement.md` |
| A metric with labels, a health check, a trace span | `Metrics`, `HealthCheck`, `withSpan` | skill `using-telemetry` |
| Send logs somewhere new | `LogTarget` with `BatchQueue` | `log-common/recipes/02-package-a-log-target.md` |
| Retry or fall back when a target fails | Wrapper targets in config | `log/07-wrapper-targets.md` |
| Redact fields | Custom `LogFilter`, or `registerSerializer` | `log/10-custom-filters.md` |
| Assert on log lines | Recording target | `log/recipes/07-capture-logs-in-tests.md` |

## Rules

- A class that logs has its own `@Logger` property. No wrapper function around the logger, no `DI.resolve(Log)` by hand.
- A command prints through its `@Logger` too, never with `console`. Only data for another program, and a secret that is
  shown once, go through `process.stdout.write()`: see "What a command prints" in `docs/cli/02-commands.md`.
- `@Logger` is silent, without a warning, while the app loads no `@spinajs/log`.
- Fields or the error come first: `log.warn({ id }, "job ${id} is late")`, `log.error(err, "save failed")`. With fields,
  the error goes under the key `error`; under `err`, or in `%s`, its message and stack are lost.
- User input goes into fields, never into the message, a printf argument or a bare `log.error(err)`: only fields are
  escaped.
- Nothing is redacted by default. JSON, Loki and OTLP targets write every field, also one the message does not name.
- The field names `logger`, `level` and `message` are reserved and dropped.
- A logger is shared by name in the whole process. Request or tenant data goes into fields or `LogContext`, not into
  `addVariable()`; `variables` passed to `@Logger` count only when they create the logger.
- Level methods check the level themselves. Guard only costly arguments: `log.getLevel() <= LogLevel.Debug`.
- `process.exit()` and signals lose what targets still buffer: `await Log.flushAll()` first.
