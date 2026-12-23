# Resolving services

Resolving turns a key into an instance: the container picks the registration, builds its dependencies, creates the object, and caches it according to its lifetime. Use `resolve()` to build or reuse, `get()` to read only what is already built, and `resolveOptional()` when a missing registration is a valid case.

## How it works

`Container.resolve(type, options?, check?)` for a single class or string key:

1. **Argument check.** A falsy `type` throws `InvalidArgument`.
2. **Strict check.** When `options === true` or `check === true`, `hasRegistered(type)` must be true in this container or an ancestor, or it throws `Error('Type <Name> is not registered at container')`.
3. **Lists.** `Array.chainOf(T)` and `Array.ofType(T)` branch off here; see [Multiple implementations](06-multiple-implementations.md).
4. **Pick the registration** (`getCurrentType`): the last entry under the key. No entry: the class itself; for a string key, the result is `null`.
5. **Factory.** A factory function is called on every resolve with `(container, ...options)`; see [Factories](08-factories.md).
6. **Owner and target** (`resolveType`): the container that owns the key's registration is found (this one or the nearest ancestor), and registrations are followed to the final class (`followRegistered`).
7. **Descriptor** (`extractDescriptor`): the lifetime and the injection list of the class and all its base classes.
8. **Cache** (`ContainerCache.getOrCreate`): a singleton-like lifetime returns the cached instance when there is one. Otherwise the dependencies are resolved and the instance is created and cached; see [Lifetimes](04-lifetimes.md).
9. **Create** (`getNewInstance`): `new Class(...injected, ...options)`; then `@Autoinject` properties are assigned; then `SyncService.resolve()` runs, or `AsyncService.resolve()` is awaited.
10. **Result.** The instance, or a `Promise` of it when anything on the way is asynchronous.

```mermaid
sequenceDiagram
  participant App
  participant C as Container
  participant R as Registry
  participant Cache as ContainerCache
  participant S as Service
  App->>C: resolve(Mailer)
  C->>R: getTypes('Mailer')
  R-->>C: [SmtpMailer] (last wins)
  C->>Cache: getOrCreate(Mailer, SmtpMailer)
  alt cached
    Cache-->>C: instance
  else not cached
    C->>C: resolveDependencies(@Inject, @Autoinject)
    C->>S: new SmtpMailer(...deps, ...options)
    C->>S: assign @Autoinject properties
    C->>S: resolve() (SyncService / AsyncService)
    C->>Cache: add, emit di.resolved.*
  end
  C-->>App: instance or Promise
```

## API

| Call | Returns | Notes |
| --- | --- | --- |
| `DI.resolve(type, options?, check?)` / `container.resolve(...)` | Instance, `Promise`, list, or `null` for an unknown string key | `options` is an array of extra constructor arguments; pass `true` as the second or third argument for the strict check |
| `container.resolveOptional(type, options?)` | Instance, or `undefined` when nothing is registered here or in an ancestor | Never builds an unregistered class |
| `DI.get(key)` / `container.get(key, parent = true)` | The last cached instance under `key`, or `undefined` | Never builds. `get(Array.ofType(T))` returns every cached instance under `T`. Factory results and `@NewInstance()` objects are never cached |
| `DI.has(key)` / `container.isResolved(key, parent = true)` | `true` when an instance is cached under `key` | Not the same as `DI.check(key)`, which asks the registry |
| `container.isCached(instance, parent = false)` | `true` when `instance` itself sits in this container's cache (with `parent`, also in an ancestor's) | Tells whether DI owns an instance, eg. before disposing it yourself |
| `container.getImplementation(type)` | The class `resolve(type)` creates, or `undefined` for a factory and for an unknown string key | Follows classes registered over others; builds nothing |
| `_resolve(type, options?, check?)` | `() => DI.resolve(type, options, check)` | A thunk over the root container, for lazy defaults |

`resolve`, `get`, `getRegisteredTypes` and `check` are also exported at the top level of `@spinajs/di`, next to the `DI` namespace.

## Sync or async

`resolve()` returns a `Promise` when:

- the class extends `AsyncService` (its `resolve()` is awaited), or
- any dependency, at any depth, resolves to a promise, or
- a `resolveFunc` of a [custom injection](11-custom-injection-decorators.md) returns one.

The return type (`ResolveResult<T>`) cannot see the dependencies. It is `Promise<T>` for an `AsyncService` (a cached `AsyncService` singleton also comes back as the instance; `await` covers both), `T | Promise<T>` for a class that declares the `ResolvesAsync` marker (a promise while its dependencies resolve, the instance once it is cached), and `T` otherwise. A plain class with an async dependency is typed `T` but arrives as a `Promise`, so `DI.resolve(Worker).run()` compiles and fails at run time. Declare the marker on such a class so the types say so:

```ts sample
import { AsyncService, Autoinject, DI, ResolvesAsync } from '@spinajs/di';

class MailTransport extends AsyncService {
  public async resolve() {
    await super.resolve(); // e.g. open a connection
  }
}

class Worker {
  declare readonly [ResolvesAsync]: true; // types only, nothing is emitted

  @Autoinject(MailTransport) // an async dependency
  protected Transport: MailTransport;

  public run() {
    return this.Transport.Resolved;
  }
}

async function main() {
  // DI.resolve(Worker).run() does not compile: the result is Worker | Promise<Worker>
  const worker = await DI.resolve(Worker);
  console.log(worker.run());
}

void main();
```

Which to use: extend `AsyncService` when the class has async setup of its own (its `resolve()` does the work) and no other base class; declare the marker when only a dependency is async, e.g. `@AutoinjectNamedService`, or the class already extends another base. `Array.ofType()` of a marked base is typed `T[] | Promise<T[]>` for the same reason. `await` the result whenever the graph contains an async service; awaiting a plain object is harmless.

## Constructor options

`options` are appended after the `@Inject` constructor arguments: `@Inject(Db) class Repo { constructor(db, table) }` gets `DI.resolve(Repo, ['users'])` as `(db, 'users')`.

They are used only when an instance is created. A cached singleton is returned as is, whatever options you pass on the next call. Use `@NewInstance()` or `@PerInstanceCheck()` for classes that take per-call arguments; see [Lifetimes](04-lifetimes.md).

## Errors

| Error | When |
| --- | --- |
| `InvalidArgument` (`@spinajs/exceptions`) | `type` is falsy; `get()` or `isResolved()` is given an `Array.chainOf(T)`; one of them or `uncache()` a list made with `.for(context)` |
| `Error('Type <Name> is not registered at container')` | Strict check, nothing registered |
| `Error('Circular dependency detected for <Name>')` | A singleton is requested again, synchronously, while it is being created |
| `ServiceNotFound` | A `serviceFunc` names a service that is not registered; `resolveNamed` finds no such name |
| `ResolveException` | A `@PerInstanceCheck()` class has no `__checkInstance__`; nothing records the type of an injected property ([Injection decorators](03-injection-decorators.md#important-behaviour)); the container was restored while the instance was being created |
| Anything a constructor or `resolve()` throws | Passed through; an async failure rejects the returned promise, and the resolve of every service that injects it, with the original error |

## Important behaviour

- Resolving an abstract base class with no registration creates an instance of the abstract class itself; JavaScript allows it. Use the strict check, `@Autoinject(Base, { check: true })` or `resolveOptional()` where that would be a mistake. Such a resolve registers nothing: `DI.check(Base)` stays `false`, and the bare instance is cached under `Base` but left out of `Array.ofType(Base)` and `Array.chainOf(Base)`.
- Concurrent async resolves of one singleton share one creation: the second caller gets the same promise, and `AsyncService.resolve()` runs once.
- A dependency that throws synchronously (its constructor, a strict check) fails the whole `resolve()` synchronously, even when an earlier dependency of the same class is still resolving async. That pending dependency's rejection is handled, so it never surfaces as an unhandled rejection.
- Only a synchronous cycle is detected. Two `AsyncService` classes whose `resolve()` methods each await the other after an earlier `await` wait forever, and two `@NewInstance()` classes that inject each other overflow the stack (`RangeError`). Break an injection cycle with `@LazyInject` on one side.
- `get()` returns the **last** cached instance under a key; `get(Array.ofType(key))` returns all of them.
- `DI.get()` and `DI.has()` look in ancestors by default (`parent = true`).

## Best practices

- In application code, prefer `@Autoinject` over calling `DI.resolve()` inside methods; the dependency stays visible and replaceable.
- Use `DI.resolve()` at the edges: entry files, CLI commands, test setup, callbacks from libraries that do not go through the container.
- Pass `check: true` (or `@Autoinject(Base, { check: true })`) for abstract bases that must have a registration, so a missing plugin fails loudly.

## Patterns and antipatterns

```ts
// Don't: Cache gets an async dependency, so this is a Promise typed as ReportBuilder
const builder = DI.resolve(ReportBuilder);
builder.build(); // TypeError: builder.build is not a function

// Do
const builder = await DI.resolve(ReportBuilder);
builder.build();
```

```ts
// Don't: get() never builds; it is undefined until something resolves Mailer
const mailer = DI.get(Mailer)!;

// Do
const mailer = DI.resolve(Mailer);
```

## Examples

### Purge old audit rows from a scheduled job

```ts sample
import { AsyncService, DI, Inject } from '@spinajs/di';

class Database extends AsyncService {
  public rows = [{ id: 1, at: new Date('2020-01-01') }, { id: 2, at: new Date() }];

  public async resolve() {
    // open the connection pool here
    await super.resolve();
  }
}

@Inject(Database)
class AuditPurger {
  constructor(protected readonly db: Database, protected readonly days: number) {}

  public purge() {
    const limit = Date.now() - this.days * 24 * 3600 * 1000;
    this.db.rows = this.db.rows.filter((r) => r.at.getTime() >= limit);
    return this.db.rows.length;
  }
}

async function nightlyJob() {
  // Database is async, so AuditPurger arrives as a promise even though it is a plain class.
  const purger = await DI.resolve(AuditPurger, [90]);
  console.log('rows left', purger.purge());
}

void nightlyJob();
```

### Use an optional integration only when installed

```ts sample
import { DI } from '@spinajs/di';

abstract class MetricsSink {
  public abstract count(name: string): void;
}

function recordSignup() {
  // undefined when no package registered a MetricsSink
  const sink = DI.RootContainer.resolveOptional(MetricsSink);
  sink?.count('signup');
}

recordSignup();
```

## Related

- [Registering services](01-registering-services.md): which registration a resolve picks.
- [Injection decorators](03-injection-decorators.md): how dependencies are declared.
- [Lifetimes](04-lifetimes.md): when a resolve reuses an instance.
- [Service lifecycle](10-service-lifecycle.md): `SyncService` and `AsyncService` initialization.
