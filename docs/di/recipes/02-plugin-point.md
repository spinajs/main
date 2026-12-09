# Build a plugin point with many implementations

Declare an abstract class as the extension contract, let any module add an implementation with `@Injectable(Contract)`, and inject all of them as a list or a `Map`. A new handler is a new class in a new file; the code that uses the handlers does not change.

## When to use

- Webhook or message handlers, one per event type.
- Health checks, export formats, password rules, validators: a set that grows with the app.
- A package that lets other packages contribute behaviour (SpinaJS itself does this for `Bootstrapper`, configuration sources and controller sources).

## What you need

- Packages: `@spinajs/di`
- Every module that contributes an implementation must be imported before the list is first resolved: import it in your entry file, or load a directory with [`@spinajs/reflection`](../../reflection/README.md).

## Steps

1. Declare the contract as an abstract class with a stable name property (`Event` below) to key implementations by.
2. Add implementations with `@Injectable(WebhookHandler)`. Each one can sit in its own module and have its own dependencies.
3. In the consumer, inject the whole set: `@Autoinject(WebhookHandler, { mapFunc: (h) => h.Event })` on a `Map` property gives a lookup by event; on an array property it gives the list in registration order.
4. Use the set. The consumer never names a concrete handler.

```ts sample
import { Autoinject, DI, Injectable } from '@spinajs/di';

type WebhookPayload = { type: string; data: Record<string, unknown> };

abstract class WebhookHandler {
  public abstract readonly Event: string;
  public abstract handle(payload: WebhookPayload): Promise<string>;
}

@Injectable(WebhookHandler)
class PaymentSucceededHandler extends WebhookHandler {
  public readonly Event = 'payment.succeeded';

  public async handle(payload: WebhookPayload) {
    return `order ${String(payload.data.orderId)} marked as paid`;
  }
}

@Injectable(WebhookHandler)
class RefundCreatedHandler extends WebhookHandler {
  public readonly Event = 'refund.created';

  public async handle(payload: WebhookPayload) {
    return `refund of ${String(payload.data.amount)} recorded`;
  }
}

class WebhookDispatcher {
  @Autoinject(WebhookHandler, { mapFunc: (h) => h.Event })
  protected Handlers: Map<string, WebhookHandler>;

  public async dispatch(payload: WebhookPayload) {
    const handler = this.Handlers.get(payload.type);
    return handler ? handler.handle(payload) : `ignored ${payload.type}`;
  }

  public get Events() {
    return [...this.Handlers.keys()];
  }
}

async function main() {
  const dispatcher = DI.resolve(WebhookDispatcher);
  console.log(dispatcher.Events);
  console.log(await dispatcher.dispatch({ type: 'payment.succeeded', data: { orderId: 1042 } }));
  console.log(await dispatcher.dispatch({ type: 'customer.created', data: {} }));
  // [ 'payment.succeeded', 'refund.created' ]
  // order 1042 marked as paid
  // ignored customer.created
}

void main();
```

## How it works

- `@Injectable(WebhookHandler)` appends each class to the list registered under `WebhookHandler`.
- `@Autoinject(WebhookHandler)` on an array or `Map` property means `Array.ofType(WebhookHandler)`: the container resolves every registration, each with its own lifetime, and caches the list. With `mapFunc` the list becomes a `Map` keyed by the returned string.
- Each handler is a singleton by default, also cached under its own name, so `DI.resolve(PaymentSucceededHandler)` returns the instance in the list.

See [Multiple implementations](../06-multiple-implementations.md) for list rules and [Injection decorators](../03-injection-decorators.md#iautoinjectoptions) for `mapFunc`.

## Variations

- **A plain list.** Declare the property as an array: `@Autoinject(WebhookHandler) protected Handlers: WebhookHandler[]`. Elements come in registration order.
- **Resolve the list directly**, eg. in an entry file: `DI.resolve(Array.ofType(WebhookHandler))`.
- **Children add their own elements.** In code that runs in a [child container](05-scope-per-tenant.md), inject `Array.chainOf(WebhookHandler)`: it merges the root's list with the child's, root first. `Array.ofType` takes only the nearest list, so a child's registration hides the root's handlers.
- **Remove a shipped plugin.** `DI.unregister(RefundCreatedHandler)` before the list is first resolved.
- **Exactly one required, or none allowed.** For a single implementation, `@Autoinject(Contract, { check: true })` fails when nothing is registered, and `@Autoinject(Contract, { optional: true })` injects `undefined`.
- **Watch plugins load.** `DI.on('di.registered.WebhookHandler', (impl) => ...)` runs for every registration; see [Container events](../12-container-events.md).

## Pitfalls

- **A module that is never imported registers nothing.** The handler silently misses from the list. Import every plugin module before the first resolve.
- **Factories and `@NewInstance()` classes are left out of `Array.ofType`.** They are built but not in the result. Use `Array.chainOf` for a list that holds them.
- **The list is shared.** Every consumer of `Array.ofType(T)` gets the same cached array. Copy it before sorting: `[...handlers].sort(byPriority)`.
- **`@Autoinject()` without a type on an array or `Map` property throws** when the class is defined. TypeScript metadata does not record element types; pass the contract.

## See also

- [Multiple implementations](../06-multiple-implementations.md)
- [Injection decorators](../03-injection-decorators.md)
- [Choose an implementation by name](06-choose-by-name.md)
- [Service lifecycle](../10-service-lifecycle.md): `Bootstrapper`, the plugin list every entry point runs
