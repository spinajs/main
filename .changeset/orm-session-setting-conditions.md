---
"@spinajs/orm": minor
"@spinajs/orm-sql": minor
"@spinajs/orm-postgres": minor
---

Every where-builder gains three conditions on a transaction-local session setting: `whereInSessionList(column, setting)` matches a column against a JSON array of strings in the setting, `whereInSessionRecords(fields, setting, where?)` matches columns against the fields of a JSON array of objects, and `whereSessionSetting(setting, value)` compares the setting's text. `@spinajs/orm` exports the abstract `SessionSettingStatement` behind them. PostgreSQL and PGlite compile them with `current_setting(name, true)`, an unset or empty list matching no row; every other driver throws `NotSupported` naming the setting when the query compiles.
