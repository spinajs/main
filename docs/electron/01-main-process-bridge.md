# Main process IPC bridge

Importing `@spinajs/electron` in the main process registers two `ipcMain` channels. Each one takes a service name and a method name, looks the service up in the root DI container and calls the method with the renderer's arguments. Use it to reach any main-process service from a renderer without writing IPC handlers by hand.

## How it works

The channels are registered once, when the main entry is first imported. Each message is answered by the service `ElectronIpcBridge`, which is resolved from the root container on the first call. It logs to the `ipc` logger; without a log package it is silent.

| Channel | Registered with | Method of `ElectronIpcBridge` | Renderer call |
| --- | --- | --- | --- |
| `__spinajsIpcBridge:call` | `ipcMain.handle` | `call(method, service, resolveArgs, ...args)` | `call(method, service, resolveArgs, ...args)` |
| `__spinajsIpcBridge:callSync` | `ipcMain.on` | `callSync(method, service, ...args)` | `callSync(method, service, ...args)` |

### Async service call (`call`)

1. The renderer calls `window.ipc.__spinaJsIpcBridge.call(method, service, resolveArgs, ...args)`, which runs `ipcRenderer.invoke('__spinajsIpcBridge:call', ...)`.
2. `ElectronIpcBridge.call()` wraps the work in `runAs(SYSTEM, 'electron-ipc', fn)` of the root `AuthzService`, once the app booted one. When `service` is `'Log'` it skips `runAs`.
3. The bridge resolves the service with `resolveArgs` by its DI name in the root container. It creates the service if nothing resolved it yet, and awaits an async service.
4. The method runs with `...args`; its awaited result goes back to the renderer.
5. Errors:
   - No registration under `service`: the call rejects (`no service named: <service> exists in DI container`).
   - `method` is not a function on the service: the call rejects (`not found in service named: <service>`).
   - The method throws or rejects: the call rejects with a new `Error` whose message ends in `cause: <original message>`.

### Sync service call (`callSync`)

1. The renderer calls `callSync(method, service, ...args)`, which runs `ipcRenderer.sendSync('__spinajsIpcBridge:callSync', ...)` and blocks the renderer until main answers.
2. `ElectronIpcBridge.callSync()` takes the service with `get(service)`: only an instance that is already resolved. It never creates one.
3. The method runs and its return value is written to `event.returnValue`.
4. Every failure writes an `Error` with the message of the failure to `event.returnValue`, and the preload script throws it in the renderer: no instance, no method, a method that throws, a result that cannot be cloned, a bridge that cannot be built. The renderer is never left waiting.

`callSync` does **not** run as `SYSTEM`: it cannot await `runAs`, so it runs unattended. An authz check or a scoped ORM query inside it is denied.

```mermaid
sequenceDiagram
  participant R as Renderer proxy
  participant P as Preload (window.ipc)
  participant M as ipcMain handler
  participant A as AuthzService.runAs
  participant D as DI root container
  R->>P: call('render', 'Templates', [], 'invoice.pug', model)
  P->>M: ipcRenderer.invoke('__spinajsIpcBridge:call', ...)
  M->>A: runAs(SYSTEM, 'electron-ipc', fn)
  A->>D: DI.resolve('Templates', [])
  D-->>A: Templates instance
  A->>A: templates.render('invoice.pug', model)
  A-->>M: html
  M-->>P: html
  P-->>R: html
```

## Configuration

The bridge reads no configuration keys. Its behaviour depends on keys of other packages:

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authz.audit.runAs` | `boolean` | see [`@spinajs/authz`](../authz/04-host-boot-and-configuration.md#configuration) | | When on, every `call` (except calls to `Log`) writes one `runAs` audit entry with reason `electron-ipc`. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Any main-process service you want the renderer to call | The service's DI name (class name or string token), root container, any lifetime | Your registration | | Register it in the main process. The renderer addresses it by that name. |
| What a renderer may do | `ElectronIpcBridge`, singleton in the root container | `ElectronIpcBridge` | Your subclass | `@Injectable(ElectronIpcBridge)` on a subclass, see [below](#ipc-bridge-custom-implementation). To filter per window, use the [preload script](02-preload-script.md#preload-bridge-custom-implementation). |
| IPC channels | `ipcMain` channels `__spinajsIpcBridge:*`, registered at import | | | Not replaceable. |

### Exposed service: custom implementation

The shipped bridge has no allowlist and no registration step of its own: whatever the main DI container can resolve by name, a renderer can call. To expose a new capability, register a service in the main process and call it by its DI name from the renderer.

- The DI name is the class name for `@Injectable()`, `@Singleton()` and `DI.register(X).as(X)`, or the string you pass to `as('...')`.
- For `callSync`, resolve the service in main before the renderer calls it: `callSync` only finds instances that already exist.
- Arguments and results cross IPC with the structured clone algorithm. Class instances arrive as plain objects, functions and promises cannot cross.

Main process: an update checker, registered under its class name.

```ts sample
import '@spinajs/log';
import '@spinajs/electron';
import { DI, Singleton } from '@spinajs/di';
import { app } from 'electron';

interface IUpdateInfo {
  current: string;
  latest: string;
  available: boolean;
}

@Singleton()
export class UpdateService {
  public async check(channel: 'stable' | 'beta'): Promise<IUpdateInfo> {
    const response = await fetch(`https://updates.example.com/${channel}/latest.json`);
    const { version } = (await response.json()) as { version: string };
    return { current: app.getVersion(), latest: version, available: version !== app.getVersion() };
  }

  public currentVersion(): string {
    return app.getVersion();
  }
}

app.whenReady().then(async () => {
  // Resolve now so that callSync('currentVersion', 'UpdateService') finds the instance.
  await DI.resolve(UpdateService);
});
```

Renderer: a typed proxy that calls it.

```ts
import { DI, Singleton } from '@spinajs/di';
import '@spinajs/electron';

interface IUpdateInfo {
  current: string;
  latest: string;
  available: boolean;
}

@Singleton()
export class UpdateService {
  public check(channel: 'stable' | 'beta'): Promise<IUpdateInfo> {
    return window.ipc.__spinaJsIpcBridge.call<IUpdateInfo>('check', 'UpdateService', [], channel);
  }

  public currentVersion(): string {
    return window.ipc.__spinaJsIpcBridge.callSync<string>('currentVersion', 'UpdateService');
  }
}

const updates = await DI.resolve(UpdateService);
const info = await updates.check('stable');
```

Giving the renderer proxy the same class name as the main service keeps the call sites identical in both processes. More proxy patterns are in [Renderer service proxies](03-renderer-services.md).

### IPC bridge: custom implementation

Extend `ElectronIpcBridge` to decide in the main process what any window may call. Import the module with the subclass before the first window loads its page: the bridge is built on the first call and kept.

```ts sample
import '@spinajs/log';
import { Injectable } from '@spinajs/di';
import { ElectronIpcBridge } from '@spinajs/electron';

const allowed: Record<string, readonly string[]> = {
  Log: ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'security', 'success'],
  ThemeService: ['current'],
};

@Injectable(ElectronIpcBridge)
export class AllowlistIpcBridge extends ElectronIpcBridge {
  public override async call(method: string, service: string, resolveArgs: unknown[], ...args: unknown[]): Promise<unknown> {
    this.assertAllowed(method, service);
    return super.call(method, service, resolveArgs, ...args);
  }

  public override callSync(method: string, service: string, ...args: unknown[]): unknown {
    this.assertAllowed(method, service);
    return super.callSync(method, service, ...args);
  }

  private assertAllowed(method: string, service: string): void {
    if (!Object.hasOwn(allowed, service) || !allowed[service].includes(method)) {
      throw new Error(`IPC call ${service}.${method}() is not allowed`);
    }
  }
}
```

- Every method on the list is open to the page with any arguments. List narrow methods of your own services: `Configuration.get`, which the renderer proxy of `Configuration` calls, answers any key.
- Override both methods. An error either of them throws reaches the renderer: `call` rejects, `callSync` throws.
- Keep the subclass synchronous. An `AsyncService`, or a class with an async dependency, resolves to a promise, and `callSync` cannot wait for it.

## Important behaviour

- **No access control.** Any renderer with the bridge can call any method of any service in the main root container. Load only trusted content in such windows, or restrict the calls: in the main process with [your own bridge](#ipc-bridge-custom-implementation), per window in your preload.
- **Calls run as `SYSTEM`.** `call` runs inside `runAs(SYSTEM, 'electron-ipc', ...)` of the root `AuthzService`, so authz checks and scoped queries in it pass. In an app that never booted authz the call runs without `runAs`.
- **No channel for the ORM.** The renderer has no `Orm` and cannot address a connection. Put the queries into a main-process service and call that, see [Keep app data in a SQLite file](recipes/03-sqlite-in-the-user-data-folder.md).
- **`Log` calls skip `runAs`.** Renderer log lines would otherwise write one audit entry each.
- **`callSync` runs unattended.** Authz checks and scoped ORM queries inside it are denied.
- **`callSync` never creates services.** It uses `get()`. A service nobody resolved yet gives `no service named: <service> exists in DI container`.
- **`callSync` needs a cloneable return value.** A method that returns a promise or a function cannot answer a sync call: the renderer gets `An object could not be cloned.`
- **Error shapes differ per channel.** Every failure on `call` rejects. On `callSync` main answers with an `Error` value, which the preload throws.
- **Root container only.** The bridge and the services it calls come from the root container, never from a child container.
- **Without a log package.** The bridge is silent and its calls work, but a renderer that logs gets a rejected call: there is no `Log` in main to answer it.
- **Main process only.** The main entry imports `ipcMain` and `app`. Importing it anywhere else fails.

## Best practices

- Give each renderer feature its own main-process facade service (`UpdateService`, `InvoiceService`) and call that, instead of calling `Orm` or `Configuration` methods with arbitrary arguments.
- Resolve every service a renderer reaches with `callSync` before you create the window.
- Prefer `call` over `callSync`: it does not block the renderer and it runs as `SYSTEM`.

## Patterns and antipatterns

```ts
// Don't: a sync call to an async method; the promise cannot cross the sync channel.
const html = window.ipc.__spinaJsIpcBridge.callSync<string>('render', 'Templates', 'invoice.pug', model);

// Do
const html = await window.ipc.__spinaJsIpcBridge.call<string>('render', 'Templates', [], 'invoice.pug', model);
```

```ts
// Don't: a facade method that takes SQL from the renderer runs it as SYSTEM with no checks.
await window.ipc.__spinaJsIpcBridge.call('run', 'DatabaseService', [], `DELETE FROM invoices WHERE id = ${id}`);

// Do: a main-process service that owns the rule.
await window.ipc.__spinaJsIpcBridge.call('cancel', 'InvoiceService', [], id);
```

## Examples

### Expose invoice rendering to the renderer

Main process: register the service; the renderer calls `render` by name.

```ts sample
import '@spinajs/log';
import '@spinajs/electron';
import { DI, Injectable } from '@spinajs/di';
import { app } from 'electron';

interface IInvoice {
  number: string;
  total: number;
}

@Injectable()
export class InvoicePrinter {
  public async render(invoice: IInvoice): Promise<string> {
    return `<h1>Invoice ${invoice.number}</h1><p>Total: ${invoice.total.toFixed(2)}</p>`;
  }
}

app.whenReady().then(async () => {
  await DI.resolve(InvoicePrinter);
});
```

Renderer:

```ts
import '@spinajs/electron';

const html = await window.ipc.__spinaJsIpcBridge.call<string>('render', 'InvoicePrinter', [], { number: 'FV/2026/10/17', total: 199.9 });
document.querySelector('#preview')!.innerHTML = html;
```

## Related

- [Preload script](02-preload-script.md): the renderer side of these channels.
- [Renderer service proxies](03-renderer-services.md): the proxies that call `Configuration`, `Intl`, `Templates` and `EmailService` over this bridge.
- [`@spinajs/authz`](../authz/01-check-flow.md#concepts): `SYSTEM`, `runAs` and unattended principals.
- [`@spinajs/di`](../di/README.md): how DI names and lifetimes decide what `DI.resolve(name)` returns.
