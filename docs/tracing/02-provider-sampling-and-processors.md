# Tracer provider, sampling and span processors

`@spinajs/tracing` registers one OpenTelemetry tracer provider for the process, with a sampler from the configuration and one attachment point, the hub, for everything that reads spans. This page is the reference; the tasks are in [Configure tracing](recipes/02-configure-tracing.md) and [Send spans to a backend or the console](recipes/03-export-spans.md).

## How it works

1. Importing `@spinajs/tracing` registers `TRACING_CONFIGURATION_SCHEMA` and `TracingBootstrapper`.
2. `TracingBootstrapper.bootstrap()` waits for `Configuration` to resolve (or takes it at once when it already did).
3. The `Tracing` service reads `tracing.*`. Its `ensure()` calls `ensureTracing()` with them.
4. `ensureTracing(options)` registers the provider, an `AsyncLocalStorage` context manager and the W3C propagator (`traceparent`, `tracestate`, `baggage`) with the OpenTelemetry API, and stores the outcome for `tracingState()`.
5. A package or your code adds span processors to `tracingState().hub`. Until one is there, no span is recorded.

## Who owns tracing

`ensureTracing()` and `tracingState()` return a `TracingState`: `{ owner, hub? }`.

| `owner` | When | `hub` | Spans |
| --- | --- | --- | --- |
| `'spinajs'` | `ensureTracing()` registered the provider | set | Id-only until a processor that is not an enricher is attached |
| `'external'` | Another OpenTelemetry SDK registered a provider first | none | Go to that SDK |
| `'none'` | `tracing.enabled` is `false`, or nothing called `ensureTracing()` yet | none | The OpenTelemetry no-op |

With owner `'none'` no context manager is registered either, so the process has no active span and no active context:

- `withSpan()` runs your code; its span has an all-zero trace id. `activeTraceIds()` returns `undefined`.
- `injectTraceContext(headers)` writes nothing. Pass the context you extracted as the second argument to forward an inbound trace; see [Spans and trace context](03-spans-and-trace-context.md#inject-and-extract).
- An HTTP response still has a `traceparent`, and its log lines a `traceId`: the `RequestId` middleware of `@spinajs/http` makes them itself.

`ensureTracing()` runs once per process. While the owner is not `'none'`, a second call returns the current state and ignores its options, also with `enabled: false`.

## The `Tracing` service

Code that needs tracing to run, for example to attach a processor at boot, injects `Tracing` or resolves it once the configuration is resolved:

| Member | Meaning |
| --- | --- |
| `ensure()` | Starts tracing as `tracing.*` configures it, and returns the `TracingState`. Tracing that already runs, an SDK of another owner and `tracing.enabled: false` are left as they are |
| `Resource` | The OpenTelemetry resource of the spans: `service.name` and `tracing.resourceAttributes`. Give it to the exporter of another signal, so that the backend shows one service |

It is one per container (`@PerChildInstance()`), because a child container can have its own configuration. The provider is one per process, so the first container that calls `ensure()` decides its options.

An isolated child container (`DI.child({ isolateSingletons: true })`) needs a `Configuration` registered in it. One that only inherits the registration of its parent gets no tracing.

## An OpenTelemetry SDK of your own

When another OpenTelemetry SDK registered a tracer provider before SpinaJS starts tracing, `tracingState().owner` is `'external'`. SpinaJS starts nothing of its own, and every SpinaJS span goes to that SDK through the OpenTelemetry API. There is no hub then:

- Add exporters, and `TenantSpanProcessor` of `@spinajs/tenancy-tracing`, to your SDK.
- `useInMemorySpans()` refuses with `useInMemorySpans: tracing is owned by 'external'; add a processor to that SDK instead`.
- `OtelTracing` of `@spinajs/telemetry-otel` warns and stays inactive.

## Options

`TracingOptions` is what `ensureTracing()` takes. `Tracing.ensure()` fills it from the [`tracing.*` keys](recipes/02-configure-tracing.md#configuration).

| Field | Type | Default |
| --- | --- | --- |
| `enabled` | `boolean` | `true` |
| `serviceName` | `string` | `tracing.serviceName`, else the `name` in the `package.json` of the working directory, else `FALLBACK_SERVICE_NAME` (`'spinajs-app'`) |
| `resourceAttributes` | `Record<string, string>` | `{}`. Applied after `serviceName`, so a `service.name` in it wins. |
| `sampler` | `{ type: SamplerType; ratio?: number }` | `{ type: 'parent-ratio', ratio: 1 }` |

`SamplerType` is `'always' | 'never' | 'ratio' | 'parent-ratio'`. `DEFAULT_TRACING_OPTIONS` holds every default except `serviceName`; it is frozen, so spread it to build your own options.

`TRACING_CONFIGURATION_SCHEMA` is the JSON schema of the section. You need it only to validate a configuration without booting the app, for example with `configurationViolations({ schemas: [TRACING_CONFIGURATION_SCHEMA], config })` of `@spinajs/testing`.

## Sampling

`HubSampler` is the sampler of the provider. It wraps the configured one:

- No sink attached: every span is answered "do not record", without asking the configured sampler.
- A sink attached: the configured sampler decides for each new span. `toString()` returns `HubSampler{<configured sampler>}`.

| `tracing.sampler.type` | A span with a parent, local or remote | A span that starts a trace |
| --- | --- | --- |
| `'parent-ratio'` | As the parent decided | `ratio` of the trace ids |
| `'ratio'` | `ratio` of the trace ids, so a whole trace is kept or dropped | `ratio` of the trace ids |
| `'always'` | Recorded | Recorded |
| `'never'` | Not recorded | Not recorded |

> [!WARNING]
> A span that is not recorded sends the trace flags `00`, also when the inbound `traceparent` said `01`. A service in id-only mode, or one that samples a trace out, therefore tells every service it passes the trace to not to sample. With a parent-based sampler those services record nothing for that trace. Attach an exporter in the first service of the chain, or use `'ratio'` in the ones behind it.

## `SpanProcessorHub`

The hub is the only span processor of the provider and forwards every span to the ones you add.

| Member | What it does |
| --- | --- |
| `add(processor, options?)` | Attaches an OpenTelemetry `SpanProcessor`; returns a function that detaches it |
| `recording` | `true` while at least one sink is attached |
| `size` | Number of attached processors, enrichers included |
| `forceFlush()` | Flushes every processor, then rethrows the first failure |
| `shutdown()` | Detaches and shuts down every processor, then rethrows the first failure. A processor added later records again. |

`HubProcessorOptions` has one option. `{ enricher: true }` marks a processor that only sets attributes in `onStart`: enrichers run before the sinks and do not turn recording on.

### Failures and shutdown

- A processor that throws in `onStart`, `onEnding` or `onEnd` does not fail the work it measures, and the others still run. The error goes to the `diag` logger of `@opentelemetry/api`, which prints nothing until you call `diag.setLogger()`.
- The detach function flushes, then shuts the processor down. It rejects when either fails, for example because the collector is unreachable. Catch that in your shutdown code, or the steps after it do not run.
- Nothing flushes the hub when the process stops. Whoever attached a processor detaches it: `OtelTracing` of `@spinajs/telemetry-otel` does it in `dispose()`, your own processors need a call in your shutdown code.

## What tracing costs

The budget is one id-only span (`startSpan` and `end`) under 1 µs. `packages/tracing/test/id-only-cost.test.ts` checks it when `SPINAJS_BENCH=1` is set. It times 100 000 spans per sample, takes the median of seven samples after three warm-up runs, and reports three numbers with the CPU, the Node version and the load average:

| Measure | Budget |
| --- | --- |
| The OpenTelemetry API's no-op tracer (reference) | none |
| Id-only mode | under 1 000 ns per span |
| Recording, with one processor that drops every span | none, reported |

## Bundled applications

In a bundle (esbuild and similar) the tracer's version is `'unknown'`: the bundle ships no `package.json` of `@spinajs/tracing`. Every span then carries `'unknown'` as its instrumentation scope version; the tracer name stays `@spinajs`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | How to replace or extend |
| --- | --- | --- | --- |
| Bootstrapper | `Bootstrapper` list | `TracingBootstrapper` | Call `ensureTracing()` or register your own SDK before the app boots; the bootstrapper then changes nothing |
| `Tracing` | `Tracing`, one per container | `Tracing` | Inject it for `ensure()` and `Resource` |
| Span output | `SpanProcessorHub`, one per process, from `tracingState().hub` | no processor | `hub.add(processor, options)` |
| Sampler, propagator, context manager | not in DI | the ones above | [Bring your own SDK](#an-opentelemetry-sdk-of-your-own) |

## Related

- [`@spinajs/telemetry-otel`](../telemetry-otel/README.md): the OTLP exporter for this hub.
- [`@spinajs/tenancy-tracing`](../tenancy-tracing/README.md): an enricher that sets the tenant.
- [Assert spans in tests](recipes/05-test-spans.md): `useInMemorySpans()` and `resetTracing()`.
