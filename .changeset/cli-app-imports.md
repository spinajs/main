---
"@spinajs/cli": minor
---

The `spinajs` bin imports the modules the new `system.cli.imports` key lists (file paths, absolute or relative to the working directory, or `file:` URLs), in order, after the configuration loads and before it builds the command tree, then runs the `Bootstrapper`s those modules registered. The bin loaded config files and command directories only, so `migrate-up` and other commands never saw the ORM driver, the models and the package migrations an application registers at import: `ORM connection driver ... not registered`, or migrations missing from the run. A listed module that fails to import stops the run with `Cannot import <entry> ( system.cli.imports ): <message>`. The key has the schema `spinajs/cli.configuration.schema.json`.
