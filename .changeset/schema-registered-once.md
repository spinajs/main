---
"@spinajs/cli": major
"@spinajs/configuration": patch
"@spinajs/email": major
"@spinajs/fs": major
"@spinajs/fs-onedrive": major
"@spinajs/hooks": major
"@spinajs/http": major
"@spinajs/intl": major
"@spinajs/intl-http": major
"@spinajs/log": major
"@spinajs/queue": major
"@spinajs/scheduler": major
"@spinajs/telemetry": major
"@spinajs/templates": major
"@spinajs/templates-csv": major
"@spinajs/templates-handlebars": major
"@spinajs/templates-image": major
"@spinajs/templates-mjml": major
"@spinajs/templates-pdf": major
"@spinajs/templates-pug": major
"@spinajs/tracing": major
"@spinajs/workflow": major
---

These packages register their configuration schema once, when they are imported, and no longer again from a `Bootstrapper`. The classes that only did that are removed: `EmailBootstrapper`, `FsConfigBootstrapper`, `FsOneDriveConfigBootstrapper`, `HooksConfigBootstrapper`, `HttpConfigBootstrapper`, `HttpsConfigBootstrapper`, `IntlConfigBootstrapper`, `IntlHttpConfigBootstrapper`, `SchedulerBootstrapper`, `WorkflowBootstrapper`, `TemplatesConfigBootstrapper`, `CsvTemplatesConfigBootstrapper`, `HandlebarsTemplatesConfigBootstrapper`, `ImageTemplatesConfigBootstrapper`, `MjmlTemplatesConfigBootstrapper`, `PdfTemplatesConfigBootstrapper` and `PugTemplatesConfigBootstrapper`. The `spinajs` bin checks the schemas of the modules it loaded once more before it runs a command, so a value such a module refuses still stops it.

Migration: delete imports and `DI.unregister()` calls of the removed classes. A package imported before the configuration resolves needs nothing. An entry point that runs the bootstrappers a second time, to stop on a value refused by a module that a config file imports, now registers the schemas again instead: `for (const schema of DI.get(Array.ofType<IConfigurationSchema>(CONFIGURATION_SCHEMA.key)) ?? []) registerConfigurationSchema(schema);`.
