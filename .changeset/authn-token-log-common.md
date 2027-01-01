---
"@spinajs/authn-token": major
---

The package no longer installs `@spinajs/log`, and with it `@spinajs/fs`; it uses only `@spinajs/log-common`. An application that got it only this way, one without `@spinajs/users`, lists it in its own `package.json`:

```sh
npm install @spinajs/log
```

and imports it once, in the application and in a config module when the `spinajs` commands should log too: `import '@spinajs/log';`.

Without a log package tokens work and nothing is logged. The commands report through the logger too: `authn:token-delete` and `authn:token-delete-expired` then print nothing, and a refused `authn:token-create` ends with exit code 1 and no text.
