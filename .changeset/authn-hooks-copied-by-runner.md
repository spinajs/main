---
"@spinajs/authn": major
"@spinajs/authn-http": major
"@spinajs/users": patch
---

`runHookedAction`, `hookView` and `hookCopy` are gone from `@spinajs/authn` and `@spinajs/authn/hooks`. Call `hooks.run(action, input, impl, opts)` of `@spinajs/hooks`, which copies nested input for the hooks itself; its `output` option replaces the one of `runHookedAction`, and `onRefused` the `catch` around it. New `hookFailure(refusal)` gives the `reason` and `data` of the audit event from the error `onRefused` gets; `hookRefusalOf(err, action)` stays for a `catch`.

A class instance inside an input is passed to the hooks as it is, where it could reach them as a copy without its prototype. The `session` of `authn.logout` and `authn.role.switch` is typed as what hooks get, plain data with `handle`, `identity`, `facts` and `data`. The audit events of a refused login, MFA step, re-authentication and session start no longer carry a stray `code` field; their `reason` is unchanged.

`actorView` of `@spinajs/users` returns the actor's own `attributes`; the hooks still get a frozen copy, made by the runner.
