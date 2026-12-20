# configuration recipes

Task-first guides to `@spinajs/configuration`: validated config sections, per-environment files, secrets, remote sources, implementations picked in config, runtime changes, test configurations, per-region branches and config shipped by a third-party package.

| Recipe | Use it when |
| --- | --- |
| [Give your module a validated config section](01-validated-config-section.md) | A service needs settings with defaults, type checks and one readable error at boot |
| [Use different values per environment](02-values-per-environment.md) | Development, staging, production and local machines need different values |
| [Keep secrets out of config files](03-keep-secrets-out-of-files.md) | Passwords and keys live in secret files, a vault or a cloud store |
| [Load config from a database or remote service](04-load-config-from-a-remote-service.md) | Settings come from a central service and must override the files |
| [Choose an implementation in config](05-choose-an-implementation-in-config.md) | A config value should pick the SMS provider, gateway or storage driver |
| [Change settings at runtime safely](06-change-settings-at-runtime.md) | An admin screen or script edits settings while the app runs |
| [Give each test its own configuration](07-test-with-in-memory-config.md) | Tests need their own values, independent of files and of each other |
| [Serve region-specific values with branches](08-region-values-with-branches.md) | A request or job reads values of its region, brand or market over the shared ones |
| [Ship config from a third-party package](09-ship-config-from-a-third-party-package.md) | A package outside the `@spinajs` scope brings defaults, permissions or command dirs that every app should load |
