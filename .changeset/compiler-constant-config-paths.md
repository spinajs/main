---
"@spinajs/compiler": patch
---

A configuration path given as a constant, `@Config(CACHE_KEY)` or `configuration.get(PATHS.ttl)`, is in `configUsages` of the manifest, as a path written in place is. `spinajs doctor` checks these paths too, so it can report CFG001 for one whose module has no schema.
