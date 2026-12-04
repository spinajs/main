---
"@spinajs/client": patch
---

The zod schemas are checked end to end against a booted app: every value `routeSchemas` accepts is accepted by the server, and every value it rejects gets a 400. New guide: zod schemas (mapping, what cannot be mapped, parity with the server, forms).
