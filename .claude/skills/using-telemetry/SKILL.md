---
name: using-telemetry
description: Use when a package publishes a metric, times or counts work for a dashboard, adds a readiness check, starts or reads a trace span, needs a trace id, passes a trace to another process, or guards an ops route.
---

# Metrics, health checks and spans from another package

For editing the packages themselves, read the `CLAUDE.md` of `telemetry`, `telemetry-common`, `telemetry-otel` or
`tracing` instead. Do not add a prom-client registry, an OpenTelemetry SDK or a `/health` route: one of these exists.

| Need | Mechanism | Page in `docs/` |
| --- | --- | --- |
| Time or count a code path | `Perf` of `@spinajs/log-common`; every exporter gets it | `telemetry/recipes/03-time-code-paths.md` |
| A number with labels: orders per channel, failures per reason | `Metrics.defineMetrics(prefix, defs)` | `telemetry-common/02-metric-definitions.md` |
| An in-memory value read when Prometheus scrapes, such as a pool size | A prom-client gauge with `collect()` on `getRegistry()` | `telemetry-common/04-registry-access.md` |
| Take the replica out of rotation while a dependency is down | `@Injectable(HealthCheck)` | `telemetry/recipes/04-add-readiness-checks.md` |
| A step in the trace of the current request or job | `withSpan(name, { attributes }, fn)` | `tracing/recipes/01-trace-your-own-code.md` |
| One span over several handlers, for minutes | `LongSpanRegistry` | `telemetry-otel/02-long-lived-spans.md` |
| The current trace id, for a row or a reply | `activeTraceIds()` | `tracing/03-spans-and-trace-context.md` |
| Continue the trace in another service or worker | `injectTraceContext()`, `extractTraceContext()` | `tracing/recipes/04-propagate-trace-context.md` |
| Send measurements to a new backend | `@Injectable(PerfSink)` | `telemetry/07-custom-perf-sinks.md` |
| Guard an ops route like `/metrics` | `@TelemetryAccess('<slot>')` | `telemetry/11-custom-access-policies.md` |
| Assert spans in a test | `useInMemorySpans()` of `@spinajs/tracing/testing` | `tracing/recipes/05-test-spans.md` |

| Your code | Import |
| --- | --- |
| Only publishes metrics | `@spinajs/telemetry-common`: no HTTP stack |
| Only creates or reads spans | `@spinajs/tracing` |
| Has a `HealthCheck` or a guarded ops route | `@spinajs/telemetry` |
| Keeps a span open across handlers | `@spinajs/telemetry-otel` |

HTTP requests, policies, queries, messages, scheduler runs and workflow steps have their spans already
(`docs/tracing/04-framework-spans.md`), and requests have their `http_*` metrics. Do not measure them again.

## Rules

- `labels` of `Perf` reach OpenTelemetry but not Prometheus: `perf_*` series have only `name`. A number that a Prometheus
  dashboard splits by label needs `defineMetrics()`.
- A label value comes from a short, fixed list: a route template, a driver, an outcome. Never an id, a raw path or user
  input: each value is a new series.
- Inject `Metrics` and call `defineMetrics()` where you record, with the definitions in a constant. A repeated call
  returns the same metrics; a map kept in a module variable goes stale.
- Recording never fails the work: catch the error of `defineMetrics()` and record with `?.`.
- Metric names are global, and a name defined twice in different ways throws. Use a prefix of your own: `http`, `perf`,
  `orm`, `socket` and `scheduler` are taken. The prefix joins the name with `_`, so it has no `-`.
- Pass `buckets` to a histogram. The default is 1 to 10, which puts every sub-second sample in the first one.
- Metric, span and attribute names are data in dashboards. Renaming one is a breaking change.
- The `message` and `data` of a `HealthCheck` are public. The text of a driver error goes into `data.error`, which only a
  caller with `telemetry:read` sees.
- `check()` needs its own timeout: the runner stops waiting after `telemetry.health.timeoutMs` but does not cancel the
  call. Return `down` only when the app cannot serve without the dependency; otherwise `degraded`.
- A span name is fixed; the id goes into an attribute. No personal data, tokens, bodies or SQL parameters in names,
  attributes or events: they are exported as they are.
- `withSpan` ends the span and records the class of an error, not its message. Pass `markSpanError` only when the message
  holds no user data.
- Without a span processor nothing is recorded, but trace ids work. `sampled` is then `false`: do not use it to decide
  whether an id is worth storing.
- The key of a `LongSpanRegistry` span is the id of the flow. A second `open()` with the same key ends the first span as
  an error.
