# @spinajs/telemetry-otel

For editing this package. Behaviour and API: [docs/telemetry-otel/README.md](../../docs/telemetry-otel/README.md). Read
[packages/tracing/CLAUDE.md](../tracing/CLAUDE.md) first: the tracer provider is there.

What this package sends leaves the process: a mistake leaks user data or credentials.

## Test

From `packages/telemetry-otel`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/tracing.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. No live service: the tests use an in-memory exporter or a loopback server.

- `test/support.ts` builds the services with `new`. `@Config` and `@Logger` define getters without a setter, so set a
  field with `setField()`; an assignment throws.
- Call `resetTracing()` from `@spinajs/tracing/testing` after each test: the provider is global to the process.

## Invariants

- **This package registers no global provider.** `OtelTracing` adds a processor to the hub of `@spinajs/tracing` and
  stays inactive under another SDK. `OtelPerfSink` keeps a private `MeterProvider`.
- **Off means off, also under another SDK.** `tracer()` then comes from a `ProxyTracerProvider` without a delegate;
  `trace.getTracer()` would reach the global provider. (`tracing.test.ts`)
- **A bad endpoint or a dead collector never fails the application.** An exporter that cannot be built is logged and
  `resolve()` goes on; `dispose()` never rejects.
- **An endpoint or an exporter error is logged only through `loggableEndpoint()` and `loggableReason()`**: both can
  hold a token, and the SDK repeats the URL in its messages. (`tracing-endpoint.test.ts`)
- **Only the name, the value and the labels of a `Perf` metric are exported.** `fields`, `requestId` and `error` hold
  SQL and user data. Spans get the error class, never its message.
- **What `OtelPerfSink` opens on first use starts inside `PROCESS_SCOPE`.** A timer or socket keeps the stores of the
  request that happened to come first. (`perf-sink.test.ts`)
- **`LongSpanRegistry` never breaks the flow it watches.** Each method catches and logs its own errors; only an error
  of the caller's function in `childSpan()` goes on.

## Where a change reaches further

- **`spina.authz.*` attribute names are data in customers' backends.** Most of them are also in `SpinaAttr` of
  `packages/tracing`, which the spans of `authz` use: the span and the decision record must keep the same names.
- **`DecisionLog` and `DecisionTraceContext`** are contracts of `authz`. Importing this package must not register its
  implementations: a registered `DecisionLog` turns the decision log on.
- **The OpenTelemetry packages move together**: the `^0.200.0` exporters belong to the `^2.0.0` SDK, also in `tracing`.

## Old patterns

They break the rules of `using-di`, `using-configuration` and `using-testing`. Do not copy or extend them: tracing
options read with `readTracingOptions()` in `tracing.ts` and `perf-sink.ts`; the schemas registered in these two files
and not in `schemas/`; the three mode flags of `OtelPerfSink`; services built with `new` and `setField()` in
`test/support.ts`.
