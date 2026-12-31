# @spinajs/tracing

For editing this package. Behaviour and API: [docs/tracing/README.md](../../docs/tracing/README.md). Read
[02-provider-sampling-and-processors](../../docs/tracing/02-provider-sampling-and-processors.md) before changing the
provider or the hub.

15 packages create spans here on every request or query: a mistake fails or slows calls unrelated to tracing.

## Test

From `packages/tracing`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. Suite: `npm test`.

- `test/id-only-cost.test.ts` holds the budget of a span without a processor: under 1 µs. It measures only with
  `SPINAJS_BENCH=1`; run it after a change to the sampler or `withSpan`.

## Invariants

- **A provider that is not ours stays.** `ensureTracing` registers the provider first and changes nothing else when it
  is refused; `resetTracingState` disables only the globals this package set.
- **The state of the provider is module state on purpose**: it mirrors the global slots of the OpenTelemetry API, one per
  process. `Tracing` is one per container and holds no state, only the options of that container.
- **`isNoopProvider` checks the shape, not the class.** An application can load a second copy of `@opentelemetry/api`,
  where `instanceof` is false.
- **A processor or enricher never fails the caller.** Calls into them go through `guarded`, shutdown through
  `settleAll`.
- **Hub arrays are replaced, never mutated**: a span can start or end while a processor detaches.
- **Only a sink turns recording on.** `HubSampler` answers `NOT_RECORD` without a processor. Adding an enricher must
  not change that, or importing `tenancy-tracing` would make every span expensive.
- **An id-only span is unsampled.** `childTraceIds` returns the flags `00` (`ID_ONLY_TRACE_FLAGS`), so another service
  does not record a trace that has no parent.
- **`markSpanErrorType` records the error class, not the message**, which can hold user data.

## Where a change reaches further

- **`SpinaAttr` names are data in customers' backends.** `CACHE_SPAN_ATTRIBUTES` in `packages/cache/src/trace.ts` is a
  copy of some of them; also update the table in `docs/tracing/01-span-attributes.md`.
- **`authz.*` attributes** must stay enough to rebuild the explain request (`decisionAttributes` in
  `packages/authz/src/engine/tracing.ts`).
- **The names and nesting of spans** across http, orm, queue and scheduler are asserted in `packages/tracing-e2e` and
  listed in `docs/tracing/04-framework-spans.md`.
- `telemetry-otel` and `tenancy-tracing` plug into the hub.
