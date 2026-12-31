---
"@spinajs/electron": minor
---

The main process answers the calls of a renderer with a service, `ElectronIpcBridge`. Register a subclass with `@Injectable(ElectronIpcBridge)` to decide in the main process which services and methods a renderer may call; before, only the preload script could do that. `docs/electron/01-main-process-bridge.md` has an example.

`callSync()` always gets an answer: also when the bridge cannot be built and when no log package is loaded, the renderer gets the result, or an `Error` with the message of the failure. A main process without a log package answers calls. The error of a `callSync()` whose method throws now says `on service: <name>, cause: <message>`; it said that no such service exists. The line "Electron main process exposed spinajs IPC bridge !" is no longer logged.
