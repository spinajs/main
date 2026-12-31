# @spinajs/electron

For editing this package. Behaviour and API: [docs/electron/README.md](../../docs/electron/README.md), one page per
feature.

`index.ts` is loaded by the main process, `renderer.ts` by the renderer. Once the application booted authz, a renderer
reaches every main service as `SYSTEM`, except through `callSync` and for `Log`. A mistake here skips authorization or
sends a statement to the wrong database.

## Test

From `packages/electron`, one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/electron.test.ts --grep "<name>" --bail`.

- Node has no `window`. Define `globalThis.window` with an `ipc` stub in `before` and delete it in `after`, as
  "electron renderer ORM bridge" does.
- `ipc.ts`, `preload.ts` and `variables.ts` import `electron` and are not covered. After a change there, try it in an
  Electron window.
- No test bundles `renderer.ts`. After a new import there, bundle `lib/renderer.js` with the `browser` condition: the
  packages behind it have a smaller browser entry, and a missing export fails only in the build of an application.

## Invariants

- **Logic of a call belongs in `ipc-calls.ts`**, which does not import `electron` and can be tested. `ipc.ts` only
  connects channels.
- **`Templates`, `EmailService` and the `Intl` class are declared again here** because the originals load Node modules.
  Do not replace them with imports.
- **`callServiceSync` cannot wait and must not throw.** It runs without `SYSTEM` and returns an `Error` through
  `returnValue`, which the preload throws; a throw in main leaves the renderer blocked.

## Where a change reaches further

- **A channel, its name or the order of its arguments** is written in `ipc.ts`, `preload.ts`, `IIpcRendererBridge` and
  in the preload scripts applications copied from docs page 02.
- **The proxies send service names as strings** (`Configuration`, `Log`, `Intl`, `Templates`, `EmailService`). Renaming
  such a class in its own package breaks the renderer, and the compiler does not see it.
- **A new ORM driver package** needs its token registered in `renderer.ts` and listed in docs page 05.
- **What main returns must survive the structured clone.** A function in a result, for example in a column descriptor,
  makes the call reject.

## Old patterns

They break the rules of `using-di` and `using-log`. Do not copy or extend them: the loose functions of `ipc-calls.ts`
with their `DI.get()` and `DI.resolve()`, the `log()` wrappers there and in `ipc.ts`, and `RendererOrmDriverBridge`,
which is resolved with arguments but has no `@NewInstance()`.
