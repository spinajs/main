---
"@spinajs/authz-http-admin": major
---

The admin routes tell http that a request failed when `AuthzAdmin` refuses it. An audited route (`Audit` of `@spinajs/audit-http`) records a refused role or permission change as `failed`; before, it recorded it as `ok`. Status and body stay the same.

New for your own admin routes: `resultsAnswer(results)` answers a batch and throws `CommandsRefused` when a command failed, and `adminRefusalAnswer` is the `@OnError` handler that answers it.

Breaking: `AuthzAdminController.guarded(fn, domain?)` is replaced by `adminOf(domain?)`. In a subclass, `this.guarded(async (admin) => respond(200, await admin.list(actor, query)), domain)` becomes `respond(200, await (await this.adminOf(domain)).list(actor, query))`; the class answers a thrown `AuthzAdminFailure` with its `@OnError` handler.
