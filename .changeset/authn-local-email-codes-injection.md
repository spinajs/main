---
"@spinajs/authn-local": major
---

**Breaking:** `EmailCodes` is a service of the container. It injects its `SecretStore`, and its constructor takes no argument.

- Resolve it with `DI.resolve(EmailCodes)`, or inject it with `@Autoinject(EmailCodes)`, instead of calling `new EmailCodes(secrets)`.
- To change how codes are made or checked, register your subclass for `EmailCodes`: the password service, the second-factor step and the code login all use it.
- Without a registered `SecretStore`, issuing or checking a code throws `InvalidOperation` and names what is missing.
- In a child container that registers its own `SecretStore`, register `EmailCodes` too. Otherwise the codes come from the root container and use the store of the root.
