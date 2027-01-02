# `authn:check-config` command

`authn:check-config` reports what the `authn.*` configuration gets wrong, through `checkAuthnConfig()` of [`@spinajs/authn`](../authn/README.md), for example an enrolled MFA step that `authn.mfa.steps` lacks. It prints key names, never secret values. The shipped config adds the package's `cli` directory to `system.dirs.cli`, so the command is available in every app that installs `@spinajs/authn-http`.

## How it works

1. `AuthnCheckConfig.execute()` imports each installed provider package: `@spinajs/authn-local`, `@spinajs/authn-token`, `@spinajs/authn-keys`, `@spinajs/authn-oidc`, `@spinajs/authn-totp`, `@spinajs/authn-webauthn`. A CLI process loads no package root, so without this every listed strategy would look missing. A package that is not installed is skipped; one that is installed but fails to load stops the command with its error.
2. It imports `@spinajs/authn` and runs `checkAuthnConfig(container)`. The check opens the authn store (the app database when `@spinajs/authn-orm` is loaded) to look for enrolled MFA steps.
3. It resolves the session issuer and with it the session store that `authn.session.service` names, and reports their error: `MemorySessionStore`, the default, is one outside development and test unless `authn.session.allowMemoryStore` is `true`. A store of another package is resolved only when the command loaded that package.
4. It prints one line per finding to stdout, `<level> <topic>: <message>`, or `authn:check-config: no findings`.
5. Any finding of level `error` sets the exit code to 1.

## Examples

### Check the configuration in CI before a deploy

```sh
npx spinajs authn:check-config --env production
```

The `spinajs` bin exits with the exit code the command set, so a CI step fails on any `error` finding. See [Running the CLI](../cli/01-running-the-cli.md) for `--app`, `--env` and `--apppath`.

## Important behaviour

- The command loads no package of a session store and no `@spinajs/authn-orm`. To check them too, list the module of your app that imports them in [`system.cli.imports`](../cli/01-running-the-cli.md#configuration). With `@spinajs/authn-orm` loaded the check opens the database. A loaded session store is started as in the application: it may connect, and it may create its table when its own setting says so.
- An expiration strategy of your own (`authn.session.expiration.service`) belongs in the same list. The store needs it, so without it a store that the command checks is reported as `error session`.
- The output is a report on stdout, not log output.
- Messages name configuration keys, never their values.
- The checks of `CsrfOriginGuard` run only when the http server starts, so the command reports neither a leftover `authn.http.csrf` key nor a `SameSite=None` cookie without an origin list. Both stop that start ([CSRF origin guard](04-csrf-origin-guard.md)).
- The command reads the same configuration files as the app; run it with the app's environment variables.

## Related

- [`@spinajs/authn`](../authn/13-configuration-and-boot-checks.md): `checkAuthnConfig()` and the boot checks.
- [`@spinajs/cli`](../cli/README.md): how CLI commands are found and run.
