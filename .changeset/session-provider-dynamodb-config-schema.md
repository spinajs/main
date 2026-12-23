---
"@spinajs/session-provider-dynamodb": patch
---

`authn.session.aws` has a schema and a shipped config file: `table` (non-empty), `config` (object), `configPath` (non-empty) and the read and write capacity units (at least 1, default 10) are validated and defaulted at boot.
