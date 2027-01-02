---
"@spinajs/authn-local": major
---

The package no longer installs `@spinajs/log`, and with it `@spinajs/fs`, nor `@spinajs/orm`; it uses only `@spinajs/log-common`. An application that got `@spinajs/log` only this way, one without `@spinajs/users`, lists it in its own `package.json`:

```sh
npm install @spinajs/log
```

and imports it once, in the application and in a config module when the `spinajs` commands should log too: `import '@spinajs/log';`. An application that imports `@spinajs/orm` lists that as well.

Without a log package passwords work and nothing is logged: not that a reset, invitation or code mail was not sent, not that no `PasswordMailer` is registered, and not that a rehash or a blocklist request failed. The commands report through the logger too: `authn:password-expire` then prints no counts and, when an expiry failed, ends with exit code 1 and no text. `authn:password` prints only a generated password and the reason of a refusal.
