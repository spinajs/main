---
"@spinajs/log": patch
---

An uncaught exception or unhandled rejection is reported when the logger itself fails, for example because a target has an unregistered type or throws. The handler prints the error of the logger and the original error to the console and exits with 1. Before, only the error of the logger was printed and the exit code was 7.
