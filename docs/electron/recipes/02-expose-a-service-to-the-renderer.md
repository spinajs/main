# Expose a main-process service to the renderer

Give the renderer one feature of the main process, such as reading and changing app settings, without handing it Node, the file system or the whole DI container. Write a facade service in main, allow only its methods in the preload, and call it from a renderer class with the same name.

## When to use

- The renderer needs something only the main process can do: files in the user data folder, the database, the OS.
- The window may show content you do not fully control, so it must reach a short, fixed list of methods.

## What you need

- Packages: `@spinajs/electron`, `@spinajs/di`, `@spinajs/log`, and `electron` in your app
- A main process and preload set up as in [Boot SpinaJS in the Electron main process](01-boot-in-the-main-process.md)

## Steps

1. Write the facade in main and register it with `@Injectable()`, which registers the class under its name, `SettingsService`: the renderer addresses it by that name. Treat every argument as untrusted input: the bridge passes the renderer's values as they are. Return plain data; results cross IPC as structured-cloned copies.

```ts sample
import '@spinajs/log';
import '@spinajs/electron';
import { AsyncService, DI, Injectable } from '@spinajs/di';
import { app } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const THEMES = ['light', 'dark', 'system'] as const;
type Theme = (typeof THEMES)[number];

export interface IAppSettings {
  theme: Theme;
  recentFilesLimit: number;
}

@Injectable()
export class SettingsService extends AsyncService {
  protected settings: IAppSettings = { theme: 'system', recentFilesLimit: 10 };

  protected get file(): string {
    return join(app.getPath('userData'), 'settings.json');
  }

  public async resolve(): Promise<void> {
    try {
      this.settings = { ...this.settings, ...(JSON.parse(await readFile(this.file, 'utf8')) as Partial<IAppSettings>) };
    } catch {
      // first launch, or an unreadable file: start from the defaults
    }
    await super.resolve();
  }

  public current(): IAppSettings {
    return { ...this.settings };
  }

  public async setTheme(theme: unknown): Promise<IAppSettings> {
    if (!THEMES.includes(theme as Theme)) {
      throw new Error(`Unknown theme: ${String(theme)}`);
    }

    this.settings.theme = theme as Theme;
    await writeFile(this.file, JSON.stringify(this.settings, null, 2));
    return this.current();
  }
}

export async function bootServices(): Promise<void> {
  // callSync('current', 'SettingsService') finds only an instance that already exists.
  await DI.resolve(SettingsService);
}
```

Call `bootServices()` in your main boot function after `Configuration` resolves and before the first `BrowserWindow` loads its page.

2. Allow the facade's methods in the preload, next to the framework services the window uses. Anything not listed throws in the renderer and never reaches main.

```ts sample
import { contextBridge, ipcRenderer } from 'electron';

const allowedServices: Record<string, readonly string[]> = {
  Configuration: ['get'],
  Log: ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'security', 'success'],
  SettingsService: ['current', 'setTheme'],
};

function assertAllowed(service: string, method: string): void {
  if (!allowedServices[service]?.includes(method)) {
    throw new Error(`IPC call ${service}.${method}() is not allowed from this window`);
  }
}

contextBridge.exposeInMainWorld('ipc', {
  __spinaJsIpcBridge: {
    call: (method: string, service: string, ...args: unknown[]) => {
      assertAllowed(service, method);
      return ipcRenderer.invoke('__spinajsIpcBridge:call', method, service, ...args);
    },

    callSync: (method: string, service: string, ...args: unknown[]) => {
      assertAllowed(service, method);
      const result = ipcRenderer.sendSync('__spinajsIpcBridge:callSync', method, service, ...args);
      if (result instanceof Error) {
        throw result;
      }
      return result;
    },

    callOnOrmConnection: () => Promise.reject(new Error('Database access is not allowed from this window')),
    callOnOrmSchema: () => Promise.reject(new Error('Database access is not allowed from this window')),
  },
});
```

3. In the renderer, write a proxy class with the same name. Use `callSync` for the fast read the UI needs while it renders, and `call` for the write.

```ts
import '@spinajs/electron';
import { DI, Singleton } from '@spinajs/di';

type Theme = 'light' | 'dark' | 'system';

interface IAppSettings {
  theme: Theme;
  recentFilesLimit: number;
}

@Singleton()
export class SettingsService {
  public current(): IAppSettings {
    return window.ipc.__spinaJsIpcBridge.callSync<IAppSettings>('current', 'SettingsService');
  }

  public setTheme(theme: Theme): Promise<IAppSettings> {
    return window.ipc.__spinaJsIpcBridge.call<IAppSettings>('setTheme', 'SettingsService', [], theme);
  }
}

const settings = await DI.resolve(SettingsService);
document.documentElement.dataset.theme = settings.current().theme;

document.querySelector<HTMLSelectElement>('#theme')!.addEventListener('change', async (event) => {
  const theme = (event.target as HTMLSelectElement).value as Theme;
  try {
    const saved = await settings.setTheme(theme);
    document.documentElement.dataset.theme = saved.theme;
  } catch (err) {
    // the message ends with "cause: Unknown theme: ..." from the main process
    console.error(err);
  }
});
```

The third argument of `call()` (`[]`) is the resolve arguments for the service in main; a singleton ignores them.

## How it works

```mermaid
sequenceDiagram
  participant R as Renderer SettingsService
  participant P as Preload
  participant M as Main callService
  participant A as authz runAs SYSTEM
  participant S as Main SettingsService
  R->>P: call('setTheme', 'SettingsService', [], 'dark')
  P->>P: assertAllowed('SettingsService', 'setTheme')
  P->>M: invoke('__spinajsIpcBridge:call', ...)
  M->>A: runAs(SYSTEM, 'electron-ipc', fn)
  A->>S: DI.resolve('SettingsService', []).setTheme('dark')
  S-->>M: settings copy
  M-->>R: structured clone of the settings
```

1. The main handler of `__spinajsIpcBridge:call` resolves the service by its registered name, `SettingsService`, with `DI.resolve('SettingsService', [])` in the root container and calls the method with the renderer's arguments. Its result, or a new `Error` with the cause in the message, goes back to the renderer. See [Async service call](../01-main-process-bridge.md#async-service-call-call).
2. `callSync` uses `DI.get()`: it reads an instance that already exists and never creates one. That is why `bootServices()` resolves the service before the window opens. See [Sync service call](../01-main-process-bridge.md#sync-service-call-callsync).
3. The main handlers have no allowlist of their own. The preload is the gate: page scripts see only the four functions it exposes, and with `contextIsolation` they cannot reach `ipcRenderer` around it. See [Preload bridge: custom implementation](../02-preload-script.md#preload-bridge-custom-implementation).
4. `call`, `callOnOrmConnection` and `callOnOrmSchema` run as `SYSTEM` through `authz().runAs()` when the app boots [`@spinajs/authz`](../../authz/README.md). Authz checks inside the facade pass, so the facade must apply its own rules.

## Variations

- **One preload per kind of window.** `webPreferences.preload` is set per `BrowserWindow`. Give a window that shows help pages or remote content a preload that allows only `Log`, and keep `SettingsService` for the settings window.
- **Proxy for a service that takes resolve arguments.** For a main service registered `@NewInstance()` or `@PerInstanceCheck()` that takes constructor arguments, pass them in the third argument: `call('export', 'ReportBuilder', ['pdf'], reportId)`.
- **Replace a shipped proxy.** Register your class under the token of a framework proxy, for example `DI.register(MyTemplates).as(Templates)`, to add methods the shipped one lacks. See [Renderer service proxies](../03-renderer-services.md#services-and-extension-points).

## Pitfalls

- **Returning class instances or functions.** Results are structured-cloned. Class instances arrive as plain objects without methods; a function or a `Promise` inside the result makes the call fail. Return plain objects.
- **An async method over `callSync`.** A sync call cannot wait for a `Promise`. Use `call` for any method that returns one.
- **`callSync` and authz.** `callSync` does not run as `SYSTEM`: it runs unattended, so an authz check or a scoped ORM query inside it is denied. Keep sync methods to in-memory reads.
- **Errors lose their class.** A custom error thrown in main arrives as a plain `Error`; branch on the message or return a result object such as `{ ok: false, reason: 'unknown-theme' }`.
- **A class that is not registered.** `call` resolves the service by a string name, and the container finds a string name only in its registrations. `@Singleton()` or `@NewInstance()` alone set the lifetime but register nothing, so `call` fails with `no service named: SettingsService exists in DI container`, even after main resolved the class. Use `@Injectable()`, or `DI.register(SettingsService).asSelf()`.
- **A different name in main and renderer.** A main class renamed in a refactor breaks the renderer at runtime with the same `no service named` error. A bundler that renames classes in the main bundle does the same: keep class names in the main build.
- **A generic method on the facade.** A method like `run(sql)` or `readFile(path)` gives the renderer what the allowlist was meant to deny. Give each method one job and check its arguments.

## See also

- [Main process IPC bridge](../01-main-process-bridge.md)
- [Preload script](../02-preload-script.md)
- [Renderer service proxies](../03-renderer-services.md#your-own-proxy)
- [Run code without a user](../../authz/recipes/03-run-code-without-a-user.md): `SYSTEM` and `runAs`
- [Keep app data in a SQLite file in the user data folder](03-sqlite-in-the-user-data-folder.md)
