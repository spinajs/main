---
"@spinajs/authn": minor
"@spinajs/authn-http": major
"@spinajs/authn-session": patch
---

`authn:check-config` resolves the session issuer with the session store named by `authn.session.service` and reports what the boot would refuse. A production configuration that leaves `MemorySessionStore` in place without `authn.session.allowMemoryStore: true` is reported as `error session` and the command exits with 1; it exited with 0 before, although the application could not start. A store whose package the command did not load is not checked: list the module that imports it in `system.cli.imports`. The command also loads `@spinajs/authn-webauthn` when it is installed, so a listed `PasskeyStrategy` is no longer reported as missing.

`AuthnConfigFinding` of `@spinajs/authn/boot` has the topic `session`.

`@spinajs/authn-session` ships no config file: the defaults of `authn.session.service` (`MemorySessionStore`) and `authn.session.expiration.service` (`SlidingCappedExpiration`) come from its schema. The values are the same.
