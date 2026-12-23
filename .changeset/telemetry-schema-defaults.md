---
"@spinajs/telemetry": patch
---

Every `telemetry.*` key is checked and defaulted by the telemetry configuration schema: a bad value (a `prefix` that is no Prometheus name, a cap of 0, a value of the wrong type) now fails the boot, and the `DURATION_BUCKETS_MS` export is removed (the default buckets are the schema default of `telemetry.buckets`).
