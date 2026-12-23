---
"@spinajs/orm": patch
---

The `db` schema now types and defaults `db.Connections`, `db.DefaultConnection`, `db.Aliases` and every `db.Explain`, `db.Models`, `db.WriteCapture` and `db.Transaction` key, so a wrong `db.WriteCapture.Required` fails the boot with `InvalidConfiguration` instead of an error at the first write; `DEFAULT_EXPLAIN_OPTIONS` is removed.
