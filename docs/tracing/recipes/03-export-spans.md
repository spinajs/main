# Send spans to a backend or the console

Spans leave the process through span processors attached to the hub of `@spinajs/tracing`. Attach one that is not an enricher, and the sampler decides which spans are recorded, the framework's and yours. This recipe prints spans to the console in development and stamps an attribute on every span with an enricher. For OTLP export to a tracing backend, use [`@spinajs/telemetry-otel`](../../telemetry-otel/README.md), which attaches its processor the same way.

## When to use

- You want to see spans locally without running a tracing backend.
- You need a second destination next to the OTLP export: a file, a custom collector, a sampling filter.
- Every span should carry an attribute that is known per call but is not a resource attribute (a region, a feature flag, a deployment slot).

## What you need

- Packages: `@spinajs/tracing`, `@spinajs/di`, `@spinajs/configuration`, `@opentelemetry/sdk-trace-base` (processors and exporters), `@opentelemetry/api` (the `Context` type).
- Tracing enabled (the default) and started by SpinaJS, not by an SDK of your own; see [Configure tracing](02-configure-tracing.md).

## Steps

1. Write a bootstrapper. The hub exists only once the configuration resolved, so attach when `Configuration` resolves, or at once if it already did.
2. Take the hub from `tracingState()`. Call `ensureTracing(readTracingOptions(configuration))` first when tracing has not started yet: your bootstrapper may run before `TracingBootstrapper`. It is idempotent.
3. Add each processor with `hub.add(processor, options?)`. Pass `{ enricher: true }` for a processor that only sets attributes.
4. Keep the function `add()` returns. Calling it detaches the processor, flushes it and shuts it down.

```ts sample
import { Context } from '@opentelemetry/api';
import { ConsoleSpanExporter, ReadableSpan, SimpleSpanProcessor, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { Configuration } from '@spinajs/configuration';
import { Autoinject, Bootstrapper, Container, DI, Injectable } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { ensureTracing, readTracingOptions, tracingState } from '@spinajs/tracing';

/** Sets the deployment slot on every span when it starts. */
class DeploymentSlotProcessor implements SpanProcessor {
  constructor(private readonly slot: string) {}

  public onStart(span: Span, _parentContext: Context): void {
    span.setAttribute('deployment.slot', this.slot);
  }

  public onEnd(_span: ReadableSpan): void {}

  public forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  public shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

const detachers: (() => Promise<void>)[] = [];

function attach(configuration: Configuration): void {
  const state = tracingState().owner === 'none' ? ensureTracing(readTracingOptions(configuration)) : tracingState();
  if (!state.hub) {
    // owner 'external': add processors to that SDK instead; 'none': tracing.enabled is false
    return;
  }

  detachers.push(state.hub.add(new DeploymentSlotProcessor(process.env.DEPLOYMENT_SLOT ?? 'blue'), { enricher: true }));
  if (process.env.NODE_ENV === 'development') {
    detachers.push(state.hub.add(new SimpleSpanProcessor(new ConsoleSpanExporter())));
  }
}

@Injectable(Bootstrapper)
export class SpanExportBootstrapper extends Bootstrapper {
  @Autoinject(Container)
  protected Container!: IContainer;

  public bootstrap(): void {
    const configuration = this.Container.isResolved(Configuration) ? this.Container.get(Configuration) : null;
    if (configuration) {
      attach(configuration);
      return;
    }
    this.Container.once('di.resolved.Configuration', (_container: unknown, resolved: unknown) => {
      attach(resolved as Configuration);
    });
  }
}

export async function shutdown(): Promise<void> {
  // Flushes what the processors still buffer. A detach rejects when its backend is down; the shutdown goes on.
  await Promise.allSettled(detachers.splice(0).map((detach) => detach()));
  await DI.dispose();
}
```

## How it works

1. The provider of `@spinajs/tracing` has one processor, `SpanProcessorHub`. The hub forwards `onStart`, `onEnd`, `forceFlush` and `shutdown` to the processors attached to it.
2. Enrichers run first, then the other processors (sinks), each group in the order it was added.
3. While no sink is attached, `HubSampler` records nothing. An enricher alone does not change that: importing an enricher keeps the cheap id-only mode. The first sink turns recording on, and the configured sampler decides from then on.
4. A processor that throws in `onStart`, `onEnding` or `onEnd` is reported to the OpenTelemetry `diag` logger, which prints nothing until you call `diag.setLogger()`; the other processors still run and the request does not fail.
5. `forceFlush()` and `shutdown()` of the hub call every processor, then rethrow the first failure.
6. The detach function takes the processor off the hub, then calls its `forceFlush()` and `shutdown()`, and rejects when one of them fails. A second call does nothing.

`hub.size` counts every attached processor; `hub.recording` is `true` while at least one sink is attached.

## Variations

- **OTLP export.** `OtelTracing.start()` of `@spinajs/telemetry-otel` attaches a `BatchSpanProcessor` over an OTLP exporter to this hub; [Span processors](../../telemetry-otel/03-span-processors.md) shows fan-out and filtering processors you can pass to it instead.
- **Tenant on every span.** Importing [`@spinajs/tenancy-tracing`](../../tenancy-tracing/README.md) attaches its `TenantSpanProcessor` as an enricher, with the same bootstrapper pattern as above.
- **Batch your own exporter.** Wrap any OpenTelemetry `SpanExporter` in `BatchSpanProcessor` for production and `SimpleSpanProcessor` for development.

## Pitfalls

- **Attaching before the configuration resolved.** `tracingState().hub` is `undefined` until then. Attach from the `di.resolved.Configuration` event, as above, not at module import.
- **Attaching twice.** A bootstrapper that runs for two containers attaches its processors twice, and every span is exported twice. Keep a flag, or compare the hub you attached to, as `@spinajs/tenancy-tracing` does.
- **Slow `onStart` or `onEnd`.** Both run synchronously inside every `startSpan()` and `span.end()`. Buffer and export later; never do I/O there.
- **An enricher that is meant to export.** A processor added with `{ enricher: true }` never turns recording on. Add exporters without the option.
- **An external SDK.** With owner `'external'` there is no hub; add your processors to the SDK you registered.

## See also

- [Tracer provider, sampling and span processors](../02-provider-sampling-and-processors.md)
- [Configure tracing: service name and sampling](02-configure-tracing.md)
- [Assert spans in tests](05-test-spans.md)
- [`@spinajs/telemetry-otel` span processors](../../telemetry-otel/03-span-processors.md)
- [Service lifecycle](../../di/10-service-lifecycle.md)
