# createTestApp

`createTestApp(options)` registers a Configuration, runs every registered `Bootstrapper`, resolves `Configuration` and the services in `options.resolve`, and returns a `TestApp` whose `dispose()` undoes all of it.

## How it works

1. `createTestApp()` picks the container: the root container after a snapshot (`scope: 'root'`), or a new child container (`scope: 'child'`).
2. It registers the configuration class as `Configuration`, in place of any other, and each entry of `schemas` as a configuration schema.
3. It awaits `register(container)`. This is where a test puts its fakes: nothing is resolved yet.
4. It resolves every `Bootstrapper` and awaits `bootstrap()` on each, unless `bootstrap` is `false`.
5. It resolves `Configuration`. Every registered schema validates it.
6. It resolves the entries of `resolve`, in order.
7. `dispose()` restores the root snapshot, or disposes the child.

When a step fails, `createTestApp()` undoes the boot and rejects with the error, so the next test starts clean.

## Options

`TestAppOptions` is the type of the options of `createTestApp()` and `useTestApp()`.

| Option | Default | Meaning |
| --- | --- | --- |
| `config` | `{}` | Plain object; it is the whole configuration, no files are read, every registered schema validates it. It is copied through JSON: a function, `undefined`, a class instance or a `Date` does not survive. |
| `configuration` | none | A `FrameworkConfiguration` subclass instead of `config`. Both together throw. |
| `schemas` | none | Extra `IConfigurationSchema` objects registered before Configuration resolves. |
| `register` | none | `(container) => unknown`; registrations applied before anything resolves. May be async. `register: withManifest(manifest, mode)` sets the app's [runtime manifest](03-manifests.md). |
| `resolve` | none | Classes or tokens resolved after Configuration. |
| `env` | `test` | Stands in for `APP_ENV`. Only used with `config`. |
| `scope` | `root` | `root` or `child`, see [Scopes](#scopes). |
| `bootstrap` | `true` | Run bootstrappers. |
| `bootTimeout` | `30000` | Root scope only. Milliseconds a boot may take; `0` or `Infinity` turns it off. See [Boot timeout](#boot-timeout). |
| `contractTesting` | off | `true` or options: check every HTTP response against the manifest, see [Contract tests](02-contract-tests.md). |
| `name` | `root app #N` | Root scope only. Names this app in the "still booting" and "already live" errors. |

## `TestApp`

| Member | Meaning |
| --- | --- |
| `container` | The container the app runs in: the root container, or its child. |
| `config` | The resolved `Configuration`. |
| `resolve(type)` | Resolves a class or a token in the app's container; always returns a promise. |
| `contractViolations` | Responses that broke their schema so far; empty without `contractTesting`. |
| `dispose()` | Undoes the boot. A second call returns the same result. |

## Scopes

| | `root` (default) | `child` |
| --- | --- | --- |
| Container | The root container, after a snapshot | `DI.child({ isolateSingletons: true })` |
| Use it for | Code that calls the static API (`DI.resolve`, `DI.get`), such as `@spinajs/http` | Code that only uses the injected container, such as configuration-schema tests |
| Live at the same time | One | Several |
| `dispose()` | Restores the snapshot | Disposes the child |

### `root`

`dispose()` first disposes every `Service` created since the snapshot, in reverse order, while the app's configuration and injections still work. Then it removes the registrations, values, cached singletons and event listeners added since. What was registered before the boot, for example by an import at the top of the test file, stays.

Only one root app can hold the root at a time. The slot is taken before the boot starts and released when `dispose()` has finished. `createTestApp` rejects at once and names the holder when the previous app is:

| State of the previous app | Error contains |
| --- | --- |
| Still booting | `is still booting, so root is half-built` |
| Live | `a root app is already live`, `dispose it first, or use scope 'child' for apps side by side` |
| Being disposed | `is still being disposed; wait for its dispose() to finish` |

When a service keeps starting resolutions while it disposes (a poller, a reconnect loop), `dispose()` still restores root and then rejects with the `RestoreIncomplete` error from `@spinajs/di`, which names what was still resolving.

### `child`

The child owns every singleton it resolves, even ones registered in root. Code that calls the static `DI` API still caches root-registered singletons in root. When the last open app is a child, its `dispose()` removes the root instances cached since it was created and disposes each once, so the next root app resolves fresh ones.

A child app logs through internal logger proxies while no `Configuration` is registered in root.

### Loggers

Loggers are cached by name for the whole process and keep the targets of the configuration that built them. The last open app clears them with `Log.clearLoggers()` when it is disposed or fails to boot. While another app is live they stay, as that app may hold them.

## Boot timeout

A root boot that does not finish within `bootTimeout` is abandoned: `createTestApp` rejects with `did not finish booting within N ms`, root is restored and the slot is freed.

- Resolutions in flight are disposed when they finish; the steps after the current one never run.
- Code in your own `register` callback that keeps running is not stopped.
- `useTestApp` uses 90% of the hook's mocha timeout, so the boot is abandoned before mocha gives up.
- When you call `createTestApp` from your own hook, set `bootTimeout` below `this.timeout()`. A boot that finishes after the hook timed out stays live, and nobody disposes it.

## `useTestApp`

`useTestApp(options)` boots an app in `beforeEach` and disposes it in `afterEach` of the enclosing `describe`. It returns a function that gives the current `TestApp` and throws outside a test. Pass a function when each test needs fresh options, for example a new fake.

```ts sample
import { useTestApp } from '@spinajs/testing';

describe('suite', () => {
  const app = useTestApp(() => ({ config: { app: { name: 'spec' } } }));
  it('has a fresh app per test', () => {
    app().config.set('app.name', 'changed');
  });
});
```

It needs mocha's global `beforeEach` and `afterEach`. In another runner call `createTestApp()` and `dispose()` from its hooks.

## Configuration helpers

| Function | Use it to |
| --- | --- |
| `configurationViolations({ schemas, config, env })` | Boot in a child without bootstrappers and get the paths that break a schema, `[]` on success. An error of another kind is rethrown. |
| `configurationOf(values, env = 'test')` | Get a `Configuration` class whose only source is `values`. It is what the `config` option uses; use it with a container of your own: `container.register(configurationOf({ ... })).as(Configuration)`. |
| `fakeContainer({ 'a.b': 1 })` | Test a class that only reads `@Config`, without a boot. Its configuration answers the exact path given, does not validate, and does not answer `a` from `a.b`. It cannot `resolve()`. |
| `setPastSchema(configuration, 'a.b', value)` | Write a value without the schema check, to test what reads a bad value. |
| `disposeTestApps()` | Dispose every app that is still live, latest first. When a `dispose()` fails, the others are still disposed and the first error is rethrown. |

`bindConfigurationContainer(instance, container)` of `@spinajs/configuration` binds the `@Config` properties of a `new`-ed instance to a container, for example a `fakeContainer()`.

## What a test must do itself

`dispose()` puts the DI container back and nothing else.

| What | What to do |
| --- | --- |
| A module that registers itself on import | Import it at the top of the file. Imported for the first time inside `register`, it is registered once, removed by `dispose()`, and Node does not run it again for the next app. |
| `process.env` | Save and restore each variable you change. |
| A server, socket or client you opened yourself | Close it. A `Service` of the app, such as `HttpServer`, is stopped by `dispose()`. |
| Files and database rows | Delete them, or use a new folder per test. Test databases: [`@spinajs/testing-orm`](../testing-orm/README.md). |
| Fake timers and spies | Restore them before `dispose()`: a service may wait for a real timer while it stops. |
| State in a module variable or a static member | Reset it. The snapshot covers the container only. |
| Classes decorated in the test file, when the app boots with a manifest | Call [`forgetPendingProperties()`](03-manifests.md#building-without-decorator-metadata). |

Set `SPINAJS_TEST_STRICT=1` to find leaks: a root-scope `dispose()` then throws when the number of cached entries differs from before the boot, and lists them.

## Building without decorator metadata

An app that boots with a manifest checks the undecorated types of every class the process has loaded. What to call before such a boot: [Manifests in tests](03-manifests.md#building-without-decorator-metadata).

## Related

- [Boot a fresh app for each test](recipes/01-fresh-app-per-test.md)
- [Contract tests](02-contract-tests.md)
- [Service lifecycle](../di/10-service-lifecycle.md)
