---
"@spinajs/cli": patch
---

The `spinajs` bin loads the config dir of a package that registers it (`registerPackageConfigDir`) after the configuration loaded: it reloads the configuration after a `system.cli.imports` module that registered a dir, after its second bootstrapper pass when a bootstrapper did, and after the command files were imported when one of them did. The package's defaults, permissions and `system.dirs.cli` commands are then there for the command that runs; the commands of a package that only a command file imports are not listed.
