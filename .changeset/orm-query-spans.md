---
"@spinajs/orm": minor
"@spinajs/orm-sql": minor
---

Every SQL statement a builder executes now produces an OpenTelemetry `db.query` CLIENT span (through `@spinajs/tracing`), parented to the active span, with `db.system.name`, `db.operation.name`, `db.collection.name`, the sanitized `db.query.text`, `spina.db.fingerprint` and `spina.db.connection`. Bindings never reach the span, and a failed statement records only its error type. A streamed select (`stream()`) gets one span that ends when the stream ends. `@spinajs/orm` exports `sanitizeSql`, `fingerprint`, `setStatementRecording` and `statementRecording`; while a query middleware asked for it, `SqlDriver.execute` puts each statement on `builder.Executed`. `OrmDriver.ansiQuotedIdentifiers()` tells whether `"name"` is an identifier on the connection.
