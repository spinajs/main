---
"@spinajs/cli": patch
---

The `spinajs` bin loads the config dir of a package that registers it (`registerPackageConfigDir`) after the configuration loaded: it reloads the configuration after a `system.cli.imports` module that registered a dir, and after its second bootstrapper pass when a bootstrapper did. The package's defaults, permissions and `system.dirs.cli` commands are then there for the command that runs.
