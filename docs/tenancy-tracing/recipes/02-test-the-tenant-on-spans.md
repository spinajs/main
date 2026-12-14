# Check that spans carry the tenant in a test

Dashboards and on-call searches filter by `spina.tenant.id`, so a span that loses its tenant silently drops out of them. Collect spans in memory with `@spinajs/tracing/testing`, attach `TenantSpanProcessor`, and assert the attribute of each span your code starts.

## When to use

- A job or service starts spans and must show up under its tenant in the backend.
- Code switches between one tenant and all tenants, and each span must say which.
- You moved work into or out of `runInTenant` and want to know which spans changed.

## What you need

- Packages: `@spinajs/tenancy-tracing`, `@spinajs/tenancy`, `@spinajs/tracing` (the `@spinajs/tracing/testing` entry).
- Any test runner. The sample calls `node:assert` directly; put the setup and teardown lines in your runner's `beforeEach` and `afterEach`.

## Steps

1. Call `useInMemorySpans()`. It starts tracing when nothing started it, and attaches a collector, so spans record.
2. Add `new TenantSpanProcessor()` to the hub with `{ enricher: true }`. No app boots in this test, so no bootstrapper attaches it for you.
3. Run the code under test, then read the attribute with `SpinaAttr.Tenant` from the spans `byName()` returns.
4. Detach both processors after the test, and call `resetTracing()` after the suite.

```ts sample
import assert from 'node:assert';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { TenantSpanProcessor } from '@spinajs/tenancy-tracing';
import { SpinaAttr, tracingState, withSpan } from '@spinajs/tracing';
import { resetTracing, useInMemorySpans } from '@spinajs/tracing/testing';

async function exportInvoices(tenantId: string): Promise<number> {
  return runInTenant(tenantId, () =>
    withSpan('invoices.export', {}, async () => withSpan('invoices.render', {}, async () => 3)),
  );
}

async function sendUsageReport(): Promise<void> {
  await runAcrossTenants('monthly usage report', () => withSpan('usage.report', {}, async () => undefined));
}

async function testTenantOnSpans(): Promise<void> {
  const spans = useInMemorySpans();
  const hub = tracingState().hub;
  if (!hub) {
    throw new Error('tracing is disabled or owned by another SDK');
  }
  const detachTenant = hub.add(new TenantSpanProcessor(), { enricher: true });

  try {
    await exportInvoices('t7f3k9q2');
    await sendUsageReport();
    await withSpan('cache.warmup', {}, async () => undefined);

    const tenantOf = (name: string): unknown => spans.byName(name)[0]?.attributes[SpinaAttr.Tenant];
    assert.strictEqual(tenantOf('invoices.export'), 't7f3k9q2');
    assert.strictEqual(tenantOf('invoices.render'), 't7f3k9q2');
    assert.strictEqual(tenantOf('usage.report'), '*');
    assert.strictEqual(tenantOf('cache.warmup'), undefined);
  } finally {
    await detachTenant();
    await spans.detach();
  }
}

async function main(): Promise<void> {
  await testTenantOnSpans();
  await resetTracing();
  console.log('ok');
  // ok
}

void main();
```

## How it works

1. `useInMemorySpans()` adds a sink to the hub, which turns recording on. `TenantSpanProcessor` alone would not: it is an enricher and only decorates spans another processor records.
2. Enrichers run before sinks, so the tenant is set in `onStart` before the collector stores the span in `onEnd`.
3. Each span reads the scope it starts in. `invoices.render` is tagged because it starts inside the tenant scope, not because its parent is tagged.
4. `hub.add()` returns a function that takes the processor off the hub again. Without it, the processor stays for the next test in the process.

See [Assert spans in tests](../../tracing/recipes/05-test-spans.md) for the rest of the in-memory collector: `tree()`, `waitFor()`, `reset()`.

## Variations

- **Test a whole app.** Import `@spinajs/tenancy-tracing` and boot the app with `createTestApp` of `@spinajs/testing`. Its bootstrapper attaches the processor when `Configuration` resolves, so skip step 2:

```ts
import '@spinajs/tenancy-tracing';

const app = await createTestApp({ config: {} });
const spans = useInMemorySpans();
await runInTenant('t7f3k9q2', () => withSpan('invoices.export', {}, async () => 3));
assert.strictEqual(spans.byName('invoices.export')[0].attributes[SpinaAttr.Tenant], 't7f3k9q2');
await spans.detach();
await app.dispose();
```

- **Requests.** With `@spinajs/tenancy-http` and `TenantMiddleware` on the route, the SERVER span and the `route <Controller>.<action>` span carry the tenant. The server span ends on the response's `finish` event, which can come after the client read the body: wait for it (`spans.waitFor(...)`, or poll `spans.spans()`) before asserting.

## Pitfalls

- **Adding the processor next to a booted app.** After `createTestApp` with the package imported, the bootstrapper already attached one. A second `hub.add()` attaches a second processor; the result is the same, but detach it after the test.
- **Collecting before the app booted.** `useInMemorySpans()` called first starts tracing with its defaults, and the app's `tracing.*` config is ignored for the rest of the process. Boot the app first, or call `resetTracing()` between suites.
- **Asserting on policy spans.** Policy spans start outside the action's scope and carry no tenant. Assert on the route span instead.

## See also

- [Tag every span with its tenant](01-tag-every-span-with-its-tenant.md)
- [Assert spans in tests](../../tracing/recipes/05-test-spans.md)
- [`@spinajs/tenancy-tracing`](../README.md)
- [`@spinajs/testing`](../../testing/README.md)
