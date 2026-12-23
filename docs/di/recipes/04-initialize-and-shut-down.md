# Initialize and shut down services

Services that open connections, read files or start timers need a place to do that work and a place to undo it. Extend `AsyncService` (or `SyncService`): the container calls `resolve()` once, after injection, and `dispose()` on shutdown. A `Bootstrapper` runs startup code before the app resolves its services.

## When to use

- A service must connect, warm a cache or load an index before anyone uses it.
- The process must close pools, flush buffers and stop timers on `SIGTERM`.
- Startup code must run first: register overrides, add process handlers, register schemas.

## What you need

- Packages: `@spinajs/di`
- An entry file that runs the bootstrappers and disposes the container. In a SpinaJS app built on `@spinajs/cli`, the CLI entry already runs the bootstrappers.

## Steps

1. Extend `AsyncService` and override `resolve()` for async setup. Call `await super.resolve()` at the end, which sets `Resolved` to `true`.
2. Override `dispose()` to release what `resolve()` acquired. Make it safe to call more than once.
3. Put startup code in a class that extends `Bootstrapper`, registered with `@Injectable(Bootstrapper)`.
4. In the entry file, run every bootstrapper, resolve the services, and call `DI.dispose()` on shutdown.

```ts sample
import { AsyncService, Autoinject, Bootstrapper, DI, Injectable } from '@spinajs/di';

class ConnectionPool extends AsyncService {
  public Open = 0;
  protected closed = false;

  public async resolve() {
    this.Open = await Promise.resolve(10); // open the connections here
    await super.resolve();
  }

  public async dispose() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.Open = 0;
  }
}

// A plain class: it becomes async because its dependency is async.
class OrderRepository {
  @Autoinject()
  protected Pool: ConnectionPool;

  public count() {
    return this.Pool.Open > 0 ? 3 : 0;
  }
}

@Injectable(Bootstrapper)
class ShutdownBootstrapper extends Bootstrapper {
  public bootstrap() {
    process.once('SIGTERM', () => void DI.dispose());
  }
}

async function main() {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }

  // Two callers at once share one initialization of the pool.
  const [orders, pool] = await Promise.all([DI.resolve(OrderRepository), DI.resolve(ConnectionPool)]);
  console.log(orders.count(), pool.Resolved, pool.Open);

  await DI.dispose();
  console.log(pool.Open, ShutdownBootstrapper.name);
  // 3 true 10
  // 0 ShutdownBootstrapper
}

void main();
```

## How it works

1. The container constructs the class, assigns its `@Autoinject` properties, then calls `resolve()`. For an `AsyncService` it awaits `resolve()` and returns a `Promise` of the instance.
2. A singleton is cached only after `resolve()` finishes. Concurrent resolves share one promise, so `resolve()` runs once.
3. Any class with an async dependency, at any depth, also resolves to a `Promise`. `await` the result whenever the graph contains an async service.
4. `DI.dispose()` disposes every child container, then calls `dispose()` on each cached `Service`, then clears the cache. The registrations stay, so the next resolve builds fresh instances.

See [Service lifecycle](../10-service-lifecycle.md) and [Resolving services](../02-resolving-services.md#sync-or-async).

## Variations

- **Synchronous setup.** Extend `SyncService` and override `resolve(): void`; the resolve stays synchronous.
- **Dispose plain objects too.** `DI.dispose({ plainOwners: true })` also calls `dispose()` on cached instances that are not a `Service` but have a `dispose()` method.
- **Dispose one scope.** `child.dispose()` releases only what a [child container](05-scope-per-tenant.md) cached; the root is untouched.
- **React when a service is ready.** `DI.once('di.resolved.ConnectionPool', (container, pool) => ...)` runs after an `AsyncService` finished `resolve()`; see [Container events](../12-container-events.md).

## Pitfalls

- **Work in the constructor.** `@Autoinject` properties are assigned after the constructor returns, and a promise started there cannot be awaited by callers. Do setup in `resolve()`.
- **Forgetting `super.resolve()`** leaves `Resolved` at `false`.
- **A plain class typed as sync arrives as a `Promise`** when it depends on an async service. The type of `DI.resolve(OrderRepository)` is `OrderRepository`; the value is a promise. Always `await`.
- **Dispose runs in reverse resolution order.** A repository is disposed before the pool injected into it, so it can still use the pool in its `dispose()`. A service it reached later, through `@LazyInject` or a `resolve()` at run time, may already be disposed.
- **`@NewInstance()` objects and factory results are never disposed.** The container does not cache them.
- **A bootstrapper's module must be imported** before the entry resolves `Array.ofType(Bootstrapper)`, or it does not run.

## See also

- [Service lifecycle](../10-service-lifecycle.md)
- [Resolving services](../02-resolving-services.md)
- [Pick the right lifetime for a service](03-pick-a-lifetime.md)
