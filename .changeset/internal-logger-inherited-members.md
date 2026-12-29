---
"@spinajs/internal-logger": major
---

`InternalLoggerProxy` inherits `Variables`, `Timers`, `addVariable()`, `timeStart()` and `timeEnd()` from `Log` instead of declaring them again. Its property `Targets` is protected, as in `Log`, and the protected copy `variables` of the constructor argument is gone.

Migration: `Targets` was never set, remove the read. A subclass that reads `this.variables` reads `this.Variables`.
