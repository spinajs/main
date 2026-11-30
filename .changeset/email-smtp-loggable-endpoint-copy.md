---
"@spinajs/email-smtp-transport": patch
---

The package's copy of the `loggable-endpoint.ts` helper is the same as in `@spinajs/log-otlp`, `@spinajs/log-source-graphana-loki`, `@spinajs/queue-amqp-transport` and `@spinajs/templates-puppeteer` again. The package logs no error through `loggableReason`, so no log line changes.
