---
"@spinajs/internal-logger": minor
---

From the 3.x merge-up: `InternalLogger.flush()` writes the buffered entries now, for a boot that fails before `Configuration` resolves; `dumpBuffer()` can be overridden (#913).
