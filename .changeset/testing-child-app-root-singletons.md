---
"@spinajs/testing": patch
---

A child-scope test app's `dispose()` uncaches and disposes the root singletons that code calling the static `DI` API cached in root during its life, when it is the last open app and no root app holds the root. The next root app no longer snapshots and keeps those stale instances.
