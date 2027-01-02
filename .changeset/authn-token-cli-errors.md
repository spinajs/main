---
"@spinajs/authn-token": major
---

`authn:token-create`, `authn:token-delete` and `authn:token-delete-expired` throw when they fail, and the `spinajs` bin writes the message to standard error and sets the exit code, as the commands of `@spinajs/authn-keys` do. The exit code of a failure is no longer `1` but `-1`, which a shell shows as `255`. A refused `authn:token-create` tells why also without `@spinajs/log`, and its audit event carries the user agent `spinajs-cli`, as the one of `authn:token-delete` does.

`--kind` lists its choices, `pat` and `service`, in the help. The protected `fail` of `CreateToken` is gone, and `expiryOf` throws in place of answering `null`.
