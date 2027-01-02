---
"@spinajs/authn-http": major
---

`RegistrationMailHook` has the `PasswordResetService` in the protected field `Resets`, and keeps `Container`. To migrate: a subclass that mailed through `this.Container.resolve(PasswordService)` calls the service in `await this.Resets`.

The controllers of authn-http take the services of other packages as `@LazyInject` fields. An application without one of them still starts, and the routes that need it still answer 404. `PasswordService`, `PasswordResetService` and `MfaEnrolmentService` are still built at boot, so a wrong setting of theirs still stops the start.
