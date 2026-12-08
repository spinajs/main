---
"@spinajs/log": minor
---

After logging an uncaught exception or an unhandled rejection at `fatal`, `LogBotstrapper`'s handlers flush the log targets (at most 5 s) and exit with 1, instead of keeping the process running in a state Node calls unsafe. The new `logger.exitOnUncaught` (default `true`) set to `false` keeps the old behaviour: exit code 1, process running.
