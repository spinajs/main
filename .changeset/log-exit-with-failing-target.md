---
'@spinajs/log': patch
---

A process ends on its own also when a log target cannot deliver. The flush at a clean exit starts no new round later than 5 seconds after the first one; before, a script or worker whose log file was not writable or whose log collector was down never ended. A flush that is already running is not cut off, so with an unreachable collector the exit still takes one round of retries.

`FileTarget` logs a failing write once until a write succeeds again, not on every flush, and a target that is disposed while it still initializes no longer leaves its rotation schedule running.
