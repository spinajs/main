---
"@spinajs/authz": minor
"@spinajs/authz-abac": minor
"@spinajs/authz-rebac": minor
---

`registerModelConfiguration(schema, name, container)` of `@spinajs/authz` checks and defaults the section `authz.<name>` of an authorization model with the schema of its default section, and returns the path of the section. `AbacModel` and `RebacModel` use it, and a model of your own can.

A left-over `authz.abac.connection` (or `authz.<name>.connection` of a named `AbacModel`) still stops the start, now with an `InvalidConfiguration` of the schema that names the key. The connection of the authz tables is `db.Aliases.authz`.

**Breaking** for code written against an earlier build of `@spinajs/authz-abac` and `@spinajs/authz-rebac`: `abacConfigurationSchema()`, `registerAbacConfigurationSchema()`, `rebacConfigurationSchema()` and `registerRebacConfigurationSchema()` are gone. Call `registerModelConfiguration(AUTHZ_ABAC_CONFIGURATION_SCHEMA, name, container)`, or the same with `AUTHZ_REBAC_CONFIGURATION_SCHEMA`.
