---
"@spinajs/privacy": minor
---

`spinajs privacy:retention [--yes]` applies retention now. Without a tenant option it covers the models that are not tenant models, as the schedule `privacy.retention` does; with `--tenant <id>` the tenant models of that tenant; `--all-tenants` is refused. Without `--yes` it prints what retention covers (model, columns or rows, period, counted from) and writes nothing; with `--yes` it prints the rows written per model. A failed run prints what the other models wrote, the `RetentionFailed` message on stderr, and exits 1.
