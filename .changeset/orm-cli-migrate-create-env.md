---
"@spinajs/orm-cli": major
---

`migrate-create` tags the file with the `--env` value the configuration takes. With `--env dev --env=local` the process ran as `local` while the file was tagged `dev`; both now use `chooseEnvironment()` of `@spinajs/configuration`. An environment from `APP_ENV` or `NODE_ENV` still tags no file. Migration: `parseEnvArgv()` is removed; use `chooseEnvironment()` and take its `name` when `from` is `'--env'`.
