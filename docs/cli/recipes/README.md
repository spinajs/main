# cli recipes

Task-first guides to `@spinajs/cli`: writing commands, feeding them values from flags, environment and configuration, grouping them, wrapping every command, shipping them in a package, running them from your own binary, testing them and using the shipped commands in CI.

| Recipe | Use it when |
| --- | --- |
| [Write your first command](01-first-command.md) | A maintenance task should run as `spinajs <command>` with the app's services and configuration |
| [Take option values from flags, environment and configuration](02-option-values.md) | A value differs per environment, comes from a CI secret, or must be checked and converted |
| [Group commands under a parent command](03-command-groups.md) | Related commands share a name and a setup such as a connection |
| [Add an option to every command](04-wrap-every-command.md) | Every command, also those of other packages, needs the same flag or must run inside your scope |
| [Ship commands with your own package](05-ship-commands-in-a-package.md) | A reusable package should add its commands to every app that installs it |
| [Build your own CLI entry point](06-own-entry-point.md) | The app needs its own binary, translated help, or a replaced shipped command |
| [Test a command end to end](07-test-a-command.md) | A command's parsing, exit codes and service calls need tests |
| [Gate a CI pipeline on spinajs commands](08-gate-ci.md) | Broken wiring, breaking API changes, a stale client or pending migrations should fail CI |
