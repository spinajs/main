---
"@spinajs/internal-logger": patch
---

Fields named `logger`, `level` or `message` no longer replace the logger name, level or message of an `InternalLogger` or `InternalLoggerProxy` entry; they are ignored, as in `@spinajs/log`.
