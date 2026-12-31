---
"@spinajs/electron": patch
---

A log line of the renderer that does not reach the main process, for example because a field holds a function or the preload script does not allow `Log`, is reported with `console.warn('log line lost', error)` in the window. A log call no longer throws into its caller or leaves an unhandled rejection.
