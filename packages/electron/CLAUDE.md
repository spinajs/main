# @spinajs/electron

For editing this package. Behaviour and API: [docs/electron/README.md](../../docs/electron/README.md), one page per
feature.

`index.ts` is loaded by the main process, `renderer.ts` by the renderer. Once the application booted authz, a renderer
reaches every main service as `SYSTEM`, except through `callSync` and for `Log`. A mistake here skips authorization.

## Test

From `packages/electron`, one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/electron.test.ts --grep "<name>" --bail`.

- Node has no `window`. Define `globalThis.window` with an `ipc` stub in `before` and delete it in `after`.
- `index.ts`, `preload.ts` and `variables.ts` import `electron` and are not covered. After a change there, try it in an
  Electron window. `ipc.ts` takes `ipcMain` as an argument, so the test connects the channels to a fake one.
- No test bundles `renderer.ts`. After a new import there, bundle `lib/renderer.js` with the `browser` condition: the
  packages behind it have a smaller browser entry, and a missing export fails only in the build of an application.

## Invariants

- **Logic of a call belongs in `ElectronIpcBridge`** (`ipc-bridge.ts`), which applications replace. `ipc.ts` only
  connects channels, at import: applications start with imports and run no bootstrappers.
- **`Templates`, `EmailService` and the `Intl` class are declared again here** because the originals load Node modules.
  Do not replace them with imports.
- **The handler of `callSync` always sets `returnValue`.** The renderer is blocked until then, so the look-up of the
  bridge, the call and the assignment, which throws for a value that cannot be cloned, stay inside its `try`. The
  preload throws an `Error` it gets. `callSync` cannot wait, so it runs without `SYSTEM`.
- **The renderer has no ORM.** Queries belong in a main-process service that the page calls by name.

## Where a change reaches further

- **A channel, its name or the order of its arguments** is written in `ipc.ts`, `preload.ts`, `IIpcRendererBridge` and
  in the preload scripts applications copied from docs page 02.
- **The proxies send service names as strings** (`Configuration`, `Log`, `Intl`, `Templates`, `EmailService`). Renaming
  such a class in its own package breaks the renderer, and the compiler does not see it.
- **What main returns must survive the structured clone.** A function in a result makes the call reject.
