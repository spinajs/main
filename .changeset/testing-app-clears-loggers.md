---
"@spinajs/testing": patch
---

The `dispose()` of the last open test app, or a failed boot, calls `Log.clearLoggers()` after the container is restored or disposed, so a logger an earlier app built no longer writes to that app's disposed targets in a later app.
