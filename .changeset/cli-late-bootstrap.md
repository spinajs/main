---
"@spinajs/cli": major
---

The `spinajs` bin runs the bootstrappers that command files, and the packages they import, register. Before, they never ran, so without `system.cli.imports` the `fs-*` commands answered "Filesystem documents not found" for a configured file system. A `Cli` subclass that a command file registers is used now; before, it was ignored.

Migration: a bootstrapper of your own that a command file loads now runs for every command, also for `build` and `--version`, and the command fails when it throws. When it calls `registerConfigurationSchema()` for a value that is absent in a build stage, call `registerConfigurationSchemaAtImport()` in the module instead, or give the build stage a placeholder. An entry point of your own that copies the bin adds `await Cli.prototype.Commands` and one more pass of the bootstrappers before `DI.resolve(Cli)`.
