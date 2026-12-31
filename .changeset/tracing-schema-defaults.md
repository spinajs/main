---
"@spinajs/tracing": patch
---

Tracing starts with `tracing.*` as the configuration schema defaulted it, and a `tracing.sampler` configured without `ratio` gets `ratio: 1` from the schema.
