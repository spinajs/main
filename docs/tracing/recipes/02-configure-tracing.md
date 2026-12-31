# Configure tracing: service name and sampling

`@spinajs/tracing` sets up one OpenTelemetry tracer provider for the whole process when the configuration loads. The `tracing.*` keys name the service, add resource attributes to every span and choose how many traces are recorded. One provider means every exporter and every package sees the same service name and the same sampling decision.

## When to use

- Your traces show up as `spinajs-app` or under your npm package name, and you want a real service name.
- The backend must tell environments, regions or versions apart.
- Recording every request costs too much in production, and you want a fraction of the traces.
- You need to check at runtime whether spans are recorded at all.

## What you need

- Packages: `@spinajs/tracing` (installed with `@spinajs/http`, `@spinajs/queue` and the other packages that trace), `@spinajs/configuration`.
- A config file in your project; see [Config files](../../configuration/03-config-files.md).
- An app that runs its bootstrappers: an app started by the SpinaJS CLI does, and so does `createTestApp` of `@spinajs/testing`.

## Steps

1. Add the `tracing` section to a config file of your app, for example `config/tracing.js`:

```js
export default {
  tracing: {
    serviceName: 'billing-api',
    resourceAttributes: {
      'deployment.environment.name': 'production',
      'service.version': '2.4.0',
    },
    // Record 10% of new traces; a request that arrives sampled stays sampled.
    sampler: { type: 'parent-ratio', ratio: 0.1 },
  },
};
```

2. Attach a span processor, or nothing is recorded whatever the sampler says. Use [`@spinajs/telemetry-otel`](../../telemetry-otel/README.md) for OTLP, or see [Send spans to a backend or the console](03-export-spans.md).
3. Check what the process ended up with through `tracingState()`:

```ts sample
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { tracingState } from '@spinajs/tracing';

export async function tracingStatus(): Promise<string> {
  // The provider starts when Configuration resolves.
  await DI.resolve(Configuration);

  const state = tracingState();
  switch (state.owner) {
    case 'none':
      return 'off: tracing.enabled is false, or TracingBootstrapper has not run';
    case 'external':
      return 'spans go to the OpenTelemetry SDK the app registered itself';
    case 'spinajs':
      return state.hub?.recording ? `recording through ${state.hub.size} processor(s)` : 'id-only: trace ids flow, nothing is recorded';
  }
}
```

### Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `tracing.enabled` | `boolean` | `true` | | `false` registers no provider: every span is the OpenTelemetry no-op |
| `tracing.serviceName` | `string` | the `name` in `package.json` of the working directory, else `'spinajs-app'` | non-empty | The `service.name` resource attribute |
| `tracing.resourceAttributes` | `Record<string, string>` | `{}` | string values | Added to the resource of every span |
| `tracing.sampler.type` | `string` | `'parent-ratio'` | `'always'`, `'never'`, `'ratio'`, `'parent-ratio'` | How a recorded trace is chosen; see below |
| `tracing.sampler.ratio` | `number` | `1` | `0` to `1` | Fraction of traces for `'ratio'` and `'parent-ratio'` |

| Sampler | Records |
| --- | --- |
| `'parent-ratio'` | What the parent decided; a trace that starts here, at `ratio` |
| `'ratio'` | `ratio` of traces, chosen by trace id; the parent's sampled flag is ignored |
| `'always'` | Every span |
| `'never'` | No span |

## How it works

1. Importing `@spinajs/tracing` registers the `tracing` config schema and `TracingBootstrapper`. The schema fills the defaults and rejects an unknown sampler type.
2. Bootstrappers run before the configuration resolves, so the bootstrapper waits for the `di.resolved.Configuration` event, then calls `ensure()` of the `Tracing` service, which passes `tracing.*` to `ensureTracing()`.
3. `ensureTracing()` does nothing when tracing is disabled or already started. When another OpenTelemetry SDK is already registered, it leaves that SDK in place and reports owner `'external'`.
4. Otherwise it registers a `BasicTracerProvider` with the service name and resource attributes, an `AsyncLocalStorage` context manager, and the W3C propagator (`traceparent`, `tracestate`, `baggage`). Its only processor is the `SpanProcessorHub`, which exporters attach to.
5. The sampler is wrapped in `HubSampler`. While the hub has no processor other than enrichers, it answers "do not record" without asking your sampler. This is the **id-only mode**: spans get trace and span ids, an inbound `traceparent` is continued, `injectTraceContext()` passes it on, and nothing is recorded or exported.
6. Once a processor is attached, your sampler decides for each new span.

## Variations

- **Turn tracing off.** `tracing: { enabled: false }`. `withSpan` still runs your code; its spans are no-ops with an all-zero trace id, queue messages get no `traceparent` and `injectTraceContext(headers)` writes nothing. See [Who owns tracing](../02-provider-sampling-and-processors.md#who-owns-tracing).
- **Bring your own OpenTelemetry SDK.** Register your provider (for example the Node SDK) before the app boots. SpinaJS detects it, reports owner `'external'` and starts nothing of its own; every SpinaJS span goes to your SDK through the global API. There is no hub then, so `@spinajs/telemetry-otel` stays inactive: add your exporters, and `TenantSpanProcessor` of [`@spinajs/tenancy-tracing`](../../tenancy-tracing/README.md), to your SDK.
- **Set values per environment.** Put the sampler in an environment file such as `config/tracing.prod.js`; see [Environments](../../configuration/02-environments.md).
- **Start tracing without the bootstrapper.** A script that does not run bootstrappers resolves the configuration and calls `DI.resolve(Tracing).ensure()` itself. It is idempotent: the first call wins.

## Pitfalls

- **A sampler but no processor.** `sampler: { type: 'always' }` records nothing until a processor is attached. Check `tracingState().hub?.recording`.
- **Services behind an id-only one record nothing.** A span that is not recorded sends trace flags `00`, and a parent-based sampler in the next service follows it; see [Sampling](../02-provider-sampling-and-processors.md#sampling).
- **Config changed after start.** The provider is created once per process. A `tracing.*` value set after the configuration resolved has no effect until the process restarts.
- **A client decides sampling under `'parent-ratio'`.** An inbound `traceparent` with the sampled flag makes the request record, and any client can send one. On a public API where that matters, use `'ratio'`, which ignores the flag.
- **`otel.serviceName` and `otel.resourceAttributes` are not read.** Set `tracing.serviceName` and `tracing.resourceAttributes`.
- **Two SDKs.** The OpenTelemetry API refuses a second global provider, so a provider you register after SpinaJS started its own is ignored. Register yours before the app boots.

## See also

- [Tracer provider, sampling and span processors](../02-provider-sampling-and-processors.md)
- [Send spans to a backend or the console](03-export-spans.md)
- [Trace a unit of work with `withSpan`](01-trace-your-own-code.md)
- [`@spinajs/telemetry-otel` tracing service](../../telemetry-otel/01-tracing-service.md)
- [Schema validation](../../configuration/06-schema-validation.md)
