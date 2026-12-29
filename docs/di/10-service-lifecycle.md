# Service lifecycle

Base classes give a service hooks the container calls: `resolve()` after injection to initialize, `dispose()` on shutdown to release resources. `Bootstrapper` is the hook for code that must run once at startup, before the app resolves its services.

## How it works

1. **Construct.** `Container.getNewInstance()` calls the constructor with the `@Inject` arguments and the resolve options.
2. **Inject.** `@Autoinject` properties are assigned.
3. **Initialize.**
   - A `SyncService` gets `resolve()` called synchronously; the instance is returned at once.
   - An `AsyncService` gets `resolve()` called and awaited; the container returns a `Promise` that settles with the instance, or rejects with the error `resolve()` threw.
4. **Cache.** A singleton-like instance is cached only after `resolve()` finishes, and concurrent resolves of it share one promise, so `resolve()` runs once per instance.
5. **Dispose.** `container.dispose()` disposes every child container first, then calls `dispose()` on each cached instance that is a `Service`, latest resolved first, and on each `Service` bound with `asValue`. With `{ plainOwners: true }` (passed on to the children) it first calls `dispose()` once on each cached value that is not a `Service` but has one, eg. a model; the container itself is skipped. Errors are collected and reported with one `console.warn`; `dispose()` itself does not reject. Then the cache is cleared and `di.dispose` is emitted.

## API

| Class | Members | Meaning |
| --- | --- | --- |
| `Service` | `Resolved: boolean` (getter), `dispose(): Promise<void>` | Base of both; `dispose()` does nothing by default |
| `SyncService` (abstract) | `resolve(): void` | Sets `Resolved` to `true`. Override for synchronous setup |
| `AsyncService` | `resolve(): Promise<void>` | Sets `Resolved` to `true`. Override for async setup: connections, file reads, remote config |
| `Bootstrapper` (abstract) | `bootstrap(): Promise<void> \| void` | Startup hook. The container does **not** run it; the app entry does |
| `DI.dispose(options?)` / `container.dispose(options?)` | `Promise<void>` | Dispose children and cached services, clear the cache; `{ plainOwners: true }` also disposes cached non-`Service` instances |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `Bootstrapper` | `Bootstrapper`, a list resolved with `Array.ofType(Bootstrapper)`; each is a singleton | none in this package; most packages ship one (eg. `LogBotstrapper` in `@spinajs/log`) | Your class | `@Injectable(Bootstrapper) class MyBootstrapper extends Bootstrapper`; remove one with `DI.unregister(Theirs)` before the entry resolves the list |
| `SyncService` / `AsyncService` subclasses | Whatever key you register them under | none | none | Extend the base class and override `resolve()` and `dispose()`; call `super.resolve()` |

### Who runs bootstrappers

The container never runs a bootstrapper; the entry point does. The `spinajs` bin and an application's own entry follow the same rule:

1. Run the bootstrappers before `DI.resolve(Configuration)`: they register DI overrides, process handlers and listeners the boot needs. Import your packages in the entry file, before this step. A package registers its bootstrappers and its configuration schemas when it is imported, so the `Configuration` checks every schema when it boots, a refused value fails the boot, and one pass is enough.
2. When a config file imports modules, resolve the list again after `Configuration`, and run only the bootstrappers that have not run yet. The `Configuration` imports the config files while it boots, and a module that a config file imports registers its bootstrappers then. Its schemas are registered then too, and a value they refuse is only logged: to stop the start, [register the schemas again](../configuration/06-schema-validation.md#schemas-stop-on-a-value-a-late-module-refuses).
3. Do the same after any later step that imports modules, eg. the controller scan of `@spinajs/http`, if a module imported there registers a bootstrapper.

Each bootstrapper runs once: remember the classes that ran. Repeat a pass until it finds nothing new, because a bootstrapper may import a module that registers another.

```ts
const ran = new Set<object>();
async function runPendingBootstrappers() {
  for (let found = true; found; ) {
    found = false;
    for (const b of DI.resolve(Array.ofType(Bootstrapper))) {
      if (ran.has(b.constructor)) continue;
      ran.add(b.constructor);
      found = true;
      await b.bootstrap();
    }
  }
}

await runPendingBootstrappers();
await DI.resolve(Configuration);
await runPendingBootstrappers();
```

The `spinajs` bin runs steps 1 and 2, the second pass after it also imported the [`system.cli.imports`](../cli/01-running-the-cli.md#configuration) modules. It runs no pass after it scans `system.dirs.cli` for commands, so a bootstrapper registered by a module that only a command file imports never runs in the CLI.

Bootstrappers typically register process handlers, listeners or DI overrides. A configuration schema needs none: its module [registers it at import](../configuration/06-schema-validation.md#schemas-register-for-a-module).

In a build without decorator metadata, a bootstrapper runs before anything can read the manifest, so an `@Autoinject()` property with no type on it throws `ResolveException`, as on any class resolved before `Configuration`. Pass the type to the decorator, `@Autoinject(Dep)`. That holds for a single class only: a list resolved here gets one instance, and the check after `Configuration` fails a `require` boot or logs a named error in `prefer`. State the list instead, `@Autoinject(Array.ofType(Dep))`. See [Building without decorator metadata](../manifest/06-building-without-decorator-metadata.md).

### A custom bootstrapper and an async service

```ts sample
import { AsyncService, Bootstrapper, DI, Injectable } from '@spinajs/di';

abstract class Mailer {
  public abstract send(to: string): string;
}

class SmtpMailer extends Mailer {
  public send(to: string) {
    return `smtp -> ${to}`;
  }
}

// Runs once at startup and wires the mailer the deployment needs.
@Injectable(Bootstrapper)
class MailBootstrapper extends Bootstrapper {
  public bootstrap() {
    DI.register(SmtpMailer).as(Mailer);
  }
}

class SearchIndex extends AsyncService {
  public Documents = 0;

  public async resolve() {
    this.Documents = await Promise.resolve(1200); // load the index from disk
    await super.resolve();
  }

  public async dispose() {
    this.Documents = 0; // close file handles
  }
}

async function start() {
  for (const b of DI.resolve(Array.ofType(Bootstrapper))) {
    await b.bootstrap();
  }

  const index = await DI.resolve(SearchIndex);
  console.log(index.Resolved, index.Documents, DI.resolve(Mailer).send('ann@example.com'), MailBootstrapper.name);

  await DI.dispose();
}

void start();
```

## Important behaviour

- An override of `resolve()` that does not call `super.resolve()` leaves `Resolved` at `false`.
- `@Autoinject` properties are available in `resolve()` but not in the constructor.
- A `SyncService.resolve()` that throws fails the `resolve()` call synchronously; an `AsyncService.resolve()` that rejects rejects the returned promise and nothing is cached. The resolve of a service that injects it rejects with the same error.
- Dispose runs in reverse resolution order. An injected dependency is resolved before the service that uses it, so it is disposed after that service and the service can still use it in its `dispose()`. A service reached later, through `@LazyInject` or a `resolve()` at run time, may already be disposed by then.
- A singleton reached through `Array.ofType(T)` is cached under `T` and under its own name; `dispose()` still calls its `dispose()` once.
- `@NewInstance()` services and factory results are never cached, so `dispose()` never reaches them.
- `dispose()` does not wait for a resolve in flight. A service that finishes after the disposal is disposed at once and never cached, and its caller gets a `ResolveException`. `clearCache()` and `clear()` do the same. Await every resolve you started before you dispose the container, or handle its rejection.
- A service that finishes resolving, or that another `dispose()` resolves, while the disposal runs is disposed next, before the older ones. A `dispose()` that resolves a new cached instance each time therefore keeps the disposal running without end.
- After `DI.dispose()` the root registry is intact; the next resolve builds fresh instances.

## Best practices

- Do I/O in `AsyncService.resolve()`, not in the constructor: errors reach the caller as a rejected resolve, and concurrent callers share one initialization.
- Guard `dispose()` with a flag so a second call is harmless.
- Keep `bootstrap()` short and side-effect focused (register overrides, handlers, listeners); resolve heavy services after all bootstrappers ran.

## Patterns and antipatterns

```ts
// Don't: async work in the constructor; failures are unhandled and callers cannot await it
class Index {
  constructor() {
    void this.load();
  }
}

// Do
class Index extends AsyncService {
  public async resolve() {
    await this.load();
    await super.resolve();
  }
}
```

## Examples

### Close a connection pool on shutdown, once

```ts sample
import { AsyncService, DI } from '@spinajs/di';

class ConnectionPool extends AsyncService {
  protected closed = false;
  public Open = 0;

  public async resolve() {
    this.Open = 10;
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

async function main() {
  const pool = await DI.resolve(ConnectionPool);
  process.once('SIGTERM', () => void DI.dispose());
  console.log(pool.Open);
}

void main();
```

## Related

- [Resolving services](02-resolving-services.md): when `resolve()` makes the result a `Promise`.
- [Lifetimes](04-lifetimes.md): which instances are cached and so disposed.
- [Child containers](05-child-containers.md): disposing one scope.
- [Container events](12-container-events.md): `di.dispose`.
