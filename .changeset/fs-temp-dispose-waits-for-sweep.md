---
"@spinajs/fs": minor
---

`fsTemp.dispose()` waits for a cleanup sweep that is still running, so no sweep touches the backend after the app is disposed. `TempCleanupStrategy` has a new `idle()`, which resolves once every sweep started with `safeCleanup()` has ended.
