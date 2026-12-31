---
"@spinajs/configuration": major
"@spinajs/email": major
"@spinajs/di": major
---

The underscore forms `_cfg`, `_service`, `_emailSend`, `_emailDeferred` and `_resolve`, and `service()` of `@spinajs/configuration`, are removed. Migration:

- `_cfg(path)` becomes `() => cfg(path)`, `_resolve(Type)` becomes `() => DI.resolve(Type)`.
- `_emailSend(mail)` and `_emailDeferred(mail)` become `emailSend(mail)` and `emailDeferred(mail)`.
- `service(path, Type)` and `_service(path, Type)()` become `resolveNamedService(DI.RootContainer, path, Type)`. Three things differ. The value at `path` must be a string: for an entry `{ service: 'X' }` write the path of its `service` key, such as `'email.smtp.service'`. There are no constructor options: resolve the class itself with them, `DI.resolve(SmtpSender, [options])`, or inject it with `@AutoinjectService(path, Type)`, which passes the configuration entry to the constructor. `DI.resolve(Type, [options])` does not read the configured name. A missing value, or a name that is not registered, is an `InvalidOption` (it was an `InvalidArgument` and a `ResolveException`), and an error of the service itself comes through as it is, not inside a `ResolveException`.

The browser entry of `@spinajs/configuration` now exports `cfg()`, in place of `_cfg()` and `_service()`.
