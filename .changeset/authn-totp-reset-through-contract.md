---
'@spinajs/authn-totp': major
---

`authn:mfa-reset` resets through the registered `MfaEnrolmentService`, so an application that replaces the service gets its own code from the command too. `TotpRecoveryCodesNotIssued` extends `InvalidOperation` and no longer `TotpAlreadyEnrolled`. The error for a stored secret that does not decrypt keeps its cause.

The type `IOtpUrlOptions` is gone: `buildOtpAuthUrl` takes the `issuer`, `algorithm`, `digits` and `period` of `TotpOptions` and a `label`, and returns the same URL. `algorithm` is now typed as `'SHA1' | 'SHA256' | 'SHA512'`.

The package no longer installs `@spinajs/log`; it logs through `@spinajs/log-common`. An application that got `@spinajs/log` only this way lists it in its own `package.json`:

```sh
npm install @spinajs/log
```

and imports it once, in the application and in a config module when the `spinajs` commands should log too: `import '@spinajs/log';`. Without a log package `authn:mfa-reset` resets and prints nothing.

The shipped config file looks for the commands in the `node_modules` of the parent folder too.
