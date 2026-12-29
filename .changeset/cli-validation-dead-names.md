---
"@spinajs/cli": major
"@spinajs/validation": major
---

Names that no package uses are removed. Migration:

- `@spinajs/cli` no longer re-exports `CommanderArgument` (the `Argument` class of commander), `Help`, `createCommand`, `createOption`, `createArgument` and the types `ExecutableCommandOptions`, `OptionValues`, `OptionValueSource`, `HookEvent`, `OutputConfiguration` and `ParseOptions`: import them from `commander`, and add it to your own dependencies in the version `@spinajs/cli` uses (`10.0.0`). `CommanderCommand`, `CommanderOption`, `CommanderError` and `InvalidArgumentError` stay.
- `ValidationFailed.getExpectedSchema()` becomes the property `schema`, the same value.
- A subclass of `DataValidator` can no longer assign `StrictValidator`: override `createAjv(options)`, which builds that instance (`options.coerceTypes` is `false` for it).
