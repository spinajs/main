# Assert spans in tests

Spans are part of your app's contract: dashboards, alerts and on-call runbooks depend on their names and attributes. `@spinajs/tracing/testing` collects the spans a test produces in memory, as a list or as a parent-child tree, so a test can check them without an exporter or a network.

## When to use

- You added `withSpan` calls and want a test to keep their names, nesting and attributes stable.
- You need to check that a failure marks the right span ERROR, without leaking the error message.
- A span ends after the code under test returned (a queue consumer, fire-and-forget work), and the test must wait for it.

## What you need

- Packages: `@spinajs/tracing` (the `@spinajs/tracing/testing` entry), `@opentelemetry/api` for `SpanStatusCode`.
- Any test runner. The sample calls `node:assert` directly; put the setup and teardown lines in your runner's `beforeEach` and `afterEach`.

## Steps

1. Call `useInMemorySpans()` before the code under test. It attaches a collector to the hub, so spans record from now on, and returns an `InMemorySpans`.
2. Run the code.
3. Read the spans: `spans()` lists every ended span, `byName(name)` filters by name, and `tree()` returns the root spans as `SpanTreeNode`s (`{ span, children }`), each level ordered by start time. A span whose parent was not collected (remote, or still open) is a root.
4. Call `detach()` after the test, and `resetTracing()` after the suite.

```ts sample
import assert from 'node:assert';
import { SpanStatusCode } from '@opentelemetry/api';
import { withSpan } from '@spinajs/tracing';
import { resetTracing, useInMemorySpans } from '@spinajs/tracing/testing';

class PaymentDeclined extends Error {}

async function checkout(orderId: number, cents: number): Promise<void> {
  await withSpan('checkout', { attributes: { 'order.id': orderId } }, async () => {
    await withSpan('stock.reserve', {}, async () => undefined);
    await withSpan('payment.charge', { attributes: { 'payment.cents': cents } }, async () => {
      if (cents > 100_000) {
        throw new PaymentDeclined(`card declined for order ${orderId}`);
      }
    });
  });
}

async function testCheckoutSpans(): Promise<void> {
  const spans = useInMemorySpans();
  try {
    await checkout(7, 1999);

    const [root] = spans.tree();
    assert.strictEqual(root.span.name, 'checkout');
    assert.strictEqual(root.span.attributes['order.id'], 7);
    assert.deepStrictEqual(
      root.children.map((child) => child.span.name),
      ['stock.reserve', 'payment.charge'],
    );

    spans.reset();
    await assert.rejects(checkout(8, 500_000), PaymentDeclined);

    const [charge] = spans.byName('payment.charge');
    // The class name only: the message, with the order id, stays off the span.
    assert.deepStrictEqual(charge.status, { code: SpanStatusCode.ERROR, message: 'PaymentDeclined' });
    assert.strictEqual(charge.attributes['error.type'], 'PaymentDeclined');
  } finally {
    await spans.detach();
  }
}

async function main(): Promise<void> {
  await testCheckoutSpans();
  await resetTracing();
  console.log('ok');
  // ok
}

void main();
```

## How it works

1. `useInMemorySpans()` starts tracing with the default options and the service name `spinajs-test` when nothing started it yet. When the app already started it, the collector joins that provider.
2. It adds a processor to the hub that stores each span synchronously in `onEnd`, so a span is readable as soon as it ended, with nothing to flush.
3. Attaching it turns recording on: without a processor, tracing stays in id-only mode and no span would be recorded (see [Configure tracing](02-configure-tracing.md#how-it-works)).
4. `reset()` empties the list. `detach()` takes the collector off the hub.
5. `resetTracing()` unregisters the provider, context manager and propagator that `@spinajs/tracing` registered, and shuts the provider down. Globals that another SDK registered stay. The next `ensureTracing()` or `useInMemorySpans()` starts again with fresh options.

## Variations

- **Wait for a span that ends later.** `await spans.waitFor('process OrderPlaced')` resolves with the first ended span of that name and rejects after 2000 ms; pass a second argument for another timeout.
- **Test a whole app.** Boot it with `createTestApp` of `@spinajs/testing` first, then call `useInMemorySpans()`. The spans then carry the service name and resource attributes of the test config.

  ```ts
  const app = await createTestApp({ config: { tracing: { serviceName: 'billing-api' } } });
  const spans = useInMemorySpans();
  ```

- **Assert the id-only header.** `ID_ONLY_TRACE_FLAGS` of `@spinajs/tracing/testing` is the trace-flags value (`'00'`) a `traceparent` carries while nothing records. Compare against it instead of a literal.
- **Use your own exporter.** `tracingState().hub?.add(new SimpleSpanProcessor(new InMemorySpanExporter()))` works too; [Span processors](../../telemetry-otel/03-span-processors.md) shows that variant through `@spinajs/telemetry-otel`.

## Pitfalls

- **Collecting before the app booted.** `useInMemorySpans()` called first starts tracing with its defaults, and the app's `tracing.*` config is ignored for the rest of the process. Boot the app first, or call `resetTracing()` between suites.
- **Forgetting `detach()`.** The collector keeps recording every span of later tests in that process, which slows them and keeps memory.
- **Comparing whole span lists.** Framework packages add spans of their own (HTTP, queue, authz). Select by `byName()` or walk `tree()` instead of asserting on `spans()` length.
- **An external SDK in the test process.** When another OpenTelemetry SDK was registered first, `useInMemorySpans()` throws `tracing is owned by 'external'`; add an in-memory processor to that SDK.

## See also

- [Trace a unit of work with `withSpan`](01-trace-your-own-code.md)
- [Send spans to a backend or the console](03-export-spans.md)
- [`@spinajs/testing`](../../testing/README.md)
