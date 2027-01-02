---
"@spinajs/authn-token": major
---

The failure event of a token action that a hook stopped by failing (`hook_error` on `token.create`, `token.revoke`, `token.rotate` and `token.update`) now names the hook: `data.hook` is its class and `data.failure` is `error`, `timeout` or `depth`, as in the events of `@spinajs/authn`. Errors, answers and the events of a refusal stay as they were.

A subclass of `DbTokenService` no longer has the protected `publishRefusal`; the service audits a stopped action in the `onRefused` of `Hooks.run`.
