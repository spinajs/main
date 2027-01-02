---
"@spinajs/authn": major
"@spinajs/authn-local": major
"@spinajs/authn-http": major
"@spinajs/authn-testing": major
"@spinajs/users": major
"@spinajs/users-http": major
---

**Breaking:** address verification has a contract of its own, `AddressVerificationService` of `@spinajs/authn/contracts`, and importing `@spinajs/authn-local` registers its implementation, `LocalAddressVerificationService`.

- **An application with its own `PasswordService` that also imports `@spinajs/authn-local`, directly or through `@spinajs/users`, now serves `POST /auth/verify/request` and `POST /auth/verify`, and a registration asks for a verify mail.** To keep both off, call `DI.unregister(LocalAddressVerificationService)` before the application boots.
- `requestVerification()`, `requestAddressChange()` and `redeemVerification()` move from `PasswordService` and `LocalPasswordService` to the new service. Resolve or inject `AddressVerificationService` to call them; an application that implements them itself registers a class for that contract. A subclass of `LocalPasswordService` that overrides a verification method extends `LocalAddressVerificationService` instead. A child container that registers `LocalPasswordService` over stores of its own registers `LocalAddressVerificationService` too, or it verifies over the stores of the root.
- `authn-http` mounts the verification routes while an `AddressVerificationService` is registered. `requestEmailChange()` of `users` throws `InvalidOption` without one, and `users-http` mails no verify link for an address an administrator changed.
- `PasswordResetRequestResult`, `AddressVerificationRequestResult` and `CodeRequestResult` are one type, `MailRequestResult`.
- A harness of the `authn-testing` behaviour rules returns the service as the port `addressVerification`.
