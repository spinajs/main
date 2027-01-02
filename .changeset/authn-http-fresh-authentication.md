---
"@spinajs/authn-http": major
---

A route asks for a recent login or the password with an argument: `@FreshCredentials({ field?, maxAgeSeconds? })`, now exported. It runs after every policy and every other argument, takes the password off the request and the `@Body()` value, and refuses as the policy `FreshAuth` does.

- Breaking: `assertFreshAuth(container, req, maxAgeSeconds?, password?)` is removed. Take `@FreshCredentials()` on the route. An action that finds out by itself whether it needs the password injects `FreshAuthentication`, calls `confirm(client, password, ctx, maxAgeSeconds?)` and carries `@OnReauthFailed()`, which answers a wrong password with the login failure.
- Breaking: the protected `Container` of `FreshAuth` is replaced by `Fresh`, a `FreshAuthentication`.
