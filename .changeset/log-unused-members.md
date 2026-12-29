---
'@spinajs/log-common': major
'@spinajs/log': major
---

Three members that nothing read are gone: `ILogOptions.variables`, the protected `Log.AttachedToExitEvents` and the protected `Parent` of `FrameworkLogger`.

Migration: `logger.variables` in a configuration never reached a log line and is still accepted; delete it, and set fields for every line with `addVariable()` or `LogContext`. A subclass of `FrameworkLogger` that reads `this.Parent` declares its own third constructor argument: the logger factory still passes the parent there. One that passes the parent on drops that argument: `super(name, variables)`.
