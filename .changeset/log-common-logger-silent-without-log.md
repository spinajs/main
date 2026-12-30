---
"@spinajs/log-common": patch
---

A class with a `@Logger` property works in an application that loads no log package: its log lines are dropped. Before, the first one failed with `this.Log.info is not a function`. Once `@spinajs/log` or another `Log` is registered, the same property writes through it, and a `warnOnce()` call made before that does not count as written.
