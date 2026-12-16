---
"@spinajs/log": patch
---

The `uncaughtException` and `unhandledRejection` handlers that `LogBotstrapper` installs are removed again once the last container that ran it is disposed, or restored to a snapshot taken before the boot. Before, they outlived the app and ended the process with 1 on any later unhandled rejection, for example in the next test of the same mocha run.
