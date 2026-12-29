---
"@spinajs/cli": major
---

`@Command` no longer registers the class in DI under `'__cli_command__'`. The `Cli` service never read that registration; it finds commands in the folders of `system.dirs.cli` or in the manifest. Migration: `DI.getRegisteredTypes('__cli_command__')` now returns `null`. Read `(await new Cli().Commands).map((c) => c.type)` after `Configuration` is resolved. Do not resolve `Cli` for it: that runs the command line.
