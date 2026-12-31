---
"@spinajs/log-common": minor
"@spinajs/log": patch
"@spinajs/internal-logger": patch
---

`consoleByLevel()` returns the `console` method of each log level. The console targets of `@spinajs/log` and `InternalLogger` use it instead of a map each; the protected field `StdConsoleCallbackMap` stays.
