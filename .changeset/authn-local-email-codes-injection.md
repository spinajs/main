---
"@spinajs/authn-local": major
---

**Breaking:** `EmailCodes` is a service of the container. It injects its `SecretStore`, and its constructor takes no argument.

- Resolve it with `DI.resolve(EmailCodes)`, or inject it with `@Autoinject(EmailCodes)`, instead of calling `new EmailCodes(secrets)`.
- To change how codes are made or checked, register your subclass for `EmailCodes`: the mail delivery, the second-factor step and the code login all use it.
- Without a registered `SecretStore`, issuing or checking a code throws `InvalidOperation` and names what is missing.
- Each container that resolves it has its own `EmailCodes`, so a child container that registers its own `SecretStore` keeps its codes there.
- A child container with its own `SecretStore` that mails codes registers `LocalEmailCodeService`, the second-factor step and the code login there, all three. Otherwise one container mails codes that another one looks for in its own store and refuses.
