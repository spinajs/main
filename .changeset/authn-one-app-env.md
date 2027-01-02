---
"@spinajs/authn": major
"@spinajs/authn-orm": patch
"@spinajs/authn-session": patch
"@spinajs/authn-testing": patch
"@spinajs/users": patch
---

The authn packages read the app env with `explicitAppEnv(config)` of `@spinajs/configuration`. `authnAppEnv`, `authnEnvFellBack` and the type `AuthnConfigSource` of `@spinajs/authn/env` and `@spinajs/authn/boot` are gone: use `explicitAppEnv` and the type `AppEnvSource`, or `Pick<Configuration, 'get'>` for a function that only reads values.

The env is the one that `--env`, `APP_ENV`, a registered `process.env` or `NODE_ENV` named when the configuration loaded. A deployment that names none still counts as production. A variable set to `development` after the configuration loaded, or `NODE_ENV=development` beside another `APP_ENV` while a config file sets `process.env.APP_ENV` to `development`, no longer relaxes a check. Two cases are less strict: `NODE_ENV=development` when the configuration loaded and changed or removed afterwards, and a `process.env` value with `APP_ENV: 'development'` registered in the child container that holds the configuration, count as development now. A `Configuration` of your own that does not extend `FrameworkConfiguration` has to set `NamedEnv`.
