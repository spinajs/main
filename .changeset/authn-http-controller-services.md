---
"@spinajs/authn-http": major
---

`RegistrationMailHook` has no protected `Container` any more. To migrate: a subclass that read the password service with `this.Container.resolve(PasswordService)` reads `await this.Passwords`; a subclass that needs another service declares its own `@LazyInject` field.

The controllers of authn-http take the services of other packages as `@LazyInject` fields. An application without one of them still starts, and the routes that need it still answer 404. `PasswordService` and `MfaEnrolmentService` are still built at boot, so a wrong setting of theirs still stops the start.
