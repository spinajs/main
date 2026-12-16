---
"@spinajs/testing": patch
---

The `dispose()` of the last open test app calls `Log.clearLoggers()` after its container is restored or disposed, so a logger an earlier app built no longer writes to that app's disposed targets in a later app.
