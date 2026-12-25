---
"@spinajs/log": patch
"@spinajs/log-otlp": patch
"@spinajs/log-source-graphana-loki": patch
"@spinajs/tracing": patch
---

The packages no longer install libraries they never import: `@colors/colors`, `ajv` and `node-schedule` of `log`, `lodash` of the two remote log targets, and unused `@spinajs` packages of `log-otlp` and `tracing`.
