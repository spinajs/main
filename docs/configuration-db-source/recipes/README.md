# configuration-db-source recipes

Task-first guides to settings kept in the `configuration` table: exposing options to operators, applying changes while the app runs, and per-branch values. For sources, schemas and `@Config` in general, see the [`@spinajs/configuration` docs](../../configuration/README.md).

| Recipe | Use it when |
| --- | --- |
| [Keep settings in the database for operators to change](01-settings-operators-can-change.md) | Operators tune limits, addresses or switches without a deploy |
| [Apply a changed setting without a restart](02-apply-changes-without-restart.md) | A flag or limit must take effect while the app runs |
| [Give a configuration branch its own value from the database](03-branch-values-from-the-database.md) | One setting differs per region or another branch and changes at run time |
