---
"@spinajs/authn": major
"@spinajs/authn-local": major
"@spinajs/authn-http": major
"@spinajs/authn-testing": major
---

**Breaking:** mailed codes have a contract of their own, `EmailCodeService` of `@spinajs/authn/contracts`, and importing `@spinajs/authn-local` registers its implementation, `LocalEmailCodeService`.

- **An application with its own `PasswordService` that also imports `@spinajs/authn-local`, directly or through `@spinajs/users`, now serves `POST /auth/code/request` and `POST /auth/code/login`.** No code logs anyone in until `authn.strategies` lists `EmailCodeStrategy`. To keep the routes off, call `DI.unregister(LocalEmailCodeService)` before the application boots.
- `requestCode()` and `challengeCode()` move from `PasswordService` and `LocalPasswordService` to the new service. Resolve or inject `EmailCodeService` to call them; an application that implements them itself registers a class for that contract. A subclass of `LocalPasswordService` that overrides one of them extends `LocalEmailCodeService` instead. A child container that registers `LocalPasswordService` over stores of its own registers `LocalEmailCodeService` too, or codes are looked up and mailed over the stores of the root.
- A refused code request is audited with the exact reason: `code.request` names `unknown_identity`, `deleted`, `banned` or `inactive` where it said `status`. Change a filter or alert that looks for `status`.
- Importing `@spinajs/authn-local`, directly or through `@spinajs/users`, now loads the root entry of `@spinajs/authn` and registers its default services: `DefaultAuthnService`, `DefaultMfaPolicy` and `MemoryAuthnThrottle`. An application that replaces one of them registers its own class after these imports.
- An `IdentityStatusCheck` of your own now also decides who gets a mailed code. Keep the refusals of the default one, `requireVerifiedAddress` included.
- A harness of the `authn-testing` behaviour rules returns the service as the port `emailCodes`.
