---
"@spinajs/orm": patch
---

The defaults of `db.Connections`, `db.StrictTableCheck`, `db.MigrationCheck` and `db.WriteCapture.Required` come from the configuration schema only. An application configuration is not affected. A configuration class that skips the schema check, or replaces `db` after it (writes `this.Config` after `super.resolve()`), has to give these values itself; return them from `onLoad()` instead.
