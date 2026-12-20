# Boot SpinaJS in the Electron main process

Run your SpinaJS services in the Electron main process and give the window renderer access to configuration and logging over IPC. You get one configuration, one set of log targets and one DI container for the whole app, with the renderer kept behind `contextIsolation`.

## When to use

- You start a desktop app on Electron and want SpinaJS services (config, logging, ORM, your own) in it.
- Renderer code should read configuration and write to the same log targets as the main process, without Node access.

## What you need

- Packages: `@spinajs/electron`, `@spinajs/di`, `@spinajs/configuration`, `@spinajs/log`, and `electron` in your app
- A bundler for the renderer and the preload (esbuild, webpack, Vite). The renderer bundle must use the `browser` export condition; see [TypeScript setup for renderer code](../README.md#typescript-setup-for-renderer-code).

## Steps

1. Install the packages.

```sh
npm install @spinajs/electron @spinajs/di @spinajs/configuration @spinajs/log
npm install --save-dev electron
```

2. Put the app configuration in a `config` folder next to your `package.json`, for example `config/app.js`. The renderer reads it through the main process.

```js
export default {
  app: {
    theme: 'system',
  },
  logger: {
    rules: [{ name: '*', level: 'info', target: 'Console' }],
  },
};
```

3. Write the main process entry. Import `@spinajs/log` first, then `@spinajs/electron`: the second import registers the IPC handlers and the `${electron-path:...}` config variable. Resolve `Configuration` before you open a window.

```ts sample
import '@spinajs/log';
import '@spinajs/electron';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { Log } from '@spinajs/log-common';
import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';

async function boot(): Promise<void> {
  // The default config folders are relative to process.cwd(), which a packaged app does not control.
  const config = await DI.resolve(Configuration, [{ cfgCustomPaths: [join(app.getAppPath(), 'config')] }]);

  const log = DI.resolve(Log, ['app']);
  log.info(`Starting ${app.getName()} ${app.getVersion()}, theme ${config.get<string>('app.theme', 'system')}`);

  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    webPreferences: {
      preload: join(app.getAppPath(), 'dist', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });

  await win.loadFile(join(app.getAppPath(), 'dist', 'index.html'));
}

app
  .whenReady()
  .then(boot)
  .catch((err: unknown) => {
    console.error(err);
    app.exit(1);
  });

app.on('window-all-closed', () => {
  // Disposes cached services, such as the ORM and its connections, before the process ends.
  void DI.dispose().finally(() => app.quit());
});
```

4. Write the preload. It is the only code that touches `ipcRenderer`; it exposes `window.ipc.__spinaJsIpcBridge` with the four functions the renderer proxies call, and forwards only the services and methods you list. Bundle it into one CommonJS file, `dist/preload.js`: a sandboxed preload cannot load other modules.

```ts sample
import { contextBridge, ipcRenderer } from 'electron';

const allowedServices: Record<string, readonly string[]> = {
  Configuration: ['get'],
  Log: ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'security', 'success'],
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

5. In the renderer, import `@spinajs/electron` (bundled with the `browser` condition) and resolve the services as you would in Node. `Configuration` and `Log` resolve to proxies that call the main process.

```ts
import '@spinajs/electron';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration-common';
import { Log } from '@spinajs/log-common';

const config = await DI.resolve(Configuration);
const log = DI.resolve(Log, ['renderer']);

document.documentElement.dataset.theme = config.get<string>('app.theme', 'system');
log.info('Main window loaded');
```

The renderer's log line goes to the main logger named `renderer` and is written by the main `logger` rules and targets.

## How it works

```mermaid
sequenceDiagram
  participant R as Renderer
  participant P as Preload
  participant M as Main ipcMain handler
  participant C as Main Configuration
  R->>P: config.get('app.theme') via callSync
  P->>P: assertAllowed('Configuration', 'get')
  P->>M: sendSync('__spinajsIpcBridge:callSync', 'get', 'Configuration', ...)
  M->>C: DI.get('Configuration').get('app.theme', 'system')
  C-->>M: 'system'
  M-->>P: event.returnValue
  P-->>R: 'system'
```

1. `import '@spinajs/electron'` in main runs `exposeIpcBridge()`: it registers `__spinajsIpcBridge:call`, `:callSync`, `:callOnOrmConnection` and `:callOnOrmSchema` on `ipcMain`. Each handler finds a service by its DI name in the root container and calls the method. See [Main process IPC bridge](../01-main-process-bridge.md).
2. Your preload exposes four functions through `contextBridge`. Page scripts see only those functions, never `ipcRenderer`, so the allowlist cannot be bypassed from the page. See [Preload script](../02-preload-script.md).
3. The renderer entry registers `ElectronRendererConfiguration` under `Configuration` and a `Log` factory that returns `ElectronRendererLogger`. `Configuration.get()` uses `callSync`; log calls use `call` and are not awaited. See [Renderer service proxies](../03-renderer-services.md) and [Renderer logging](../04-renderer-logging.md).
4. `DI.dispose()` calls `dispose()` on every cached service in main, so the `Orm` closes its connections before `app.quit()`.

## Variations

- **Write log files to the user's log folder.** Root an fs provider at `app.getPath('logs')` and point a `FileTarget` at it; see [Electron path variables](../06-electron-path-variables.md#configuration). For rotation and retention, see [Write rotating log files](../../log/recipes/03-write-rotating-log-files.md).
- **Put Electron folders into config values.** `${electron-path:userData}`, `${electron-path:logs}` and the other `app.getPath()` names are filled wherever SpinaJS formats a value, for example a SQLite `Filename` (see [Keep app data in a SQLite file](03-sqlite-in-the-user-data-folder.md)) or a log `layout`.
- **Translations in the renderer.** Allow `Intl: ['__']` in the preload and resolve `Intl` from `@spinajs/electron` in the renderer. Resolve the main `Intl` before the window opens: `callSync` does not create services.
- **Your own services.** Expose a main-process service the same way; see [Expose a main-process service to the renderer](02-expose-a-service-to-the-renderer.md).

## Pitfalls

- **`contextIsolation: false`.** `contextBridge.exposeInMainWorld()` throws, `window.ipc` is never set, and every renderer proxy fails with `Cannot read properties of undefined`.
- **The shipped preload.** `lib/preload.js` is not in the package `exports`, it is an ES module, and it forwards every service and method. Write your own, as in step 4.
- **Config resolved after the window opens.** The renderer's first `config.get()` reaches a main process with no resolved `Configuration` and throws `no service named: Configuration exists in DI container`.
- **`set()` from the renderer.** The renderer `Configuration` implements only `get()`; `set()`, `merge()` and `load()` throw. Change settings through a main-process service.
- **Renderer types.** Without `customConditions: ["browser"]` in the renderer `tsconfig.json`, `@spinajs/electron` resolves to the main entry and the renderer classes are missing.

## See also

- [`@spinajs/electron` overview](../README.md)
- [Main process IPC bridge](../01-main-process-bridge.md)
- [Preload script](../02-preload-script.md)
- [Renderer service proxies](../03-renderer-services.md)
- [Renderer logging](../04-renderer-logging.md)
- [Expose a main-process service to the renderer](02-expose-a-service-to-the-renderer.md)
