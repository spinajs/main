---
"@spinajs/util": patch
---

The timeout strategy rejects with the error of an `OnTimeout` hook that throws or rejects; it raised an uncaught exception or an unhandled rejection before, and after a throw the call never settled.
