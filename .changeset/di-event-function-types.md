---
"@spinajs/di": patch
---

A listener passed to `DI.on` and the other event functions of `DI` can name the types of its arguments, as with `container.on`: `DI.on('di.resolved.Mailer', (container: IContainer, mailer: Mailer) => ...)`. `DI.on` also accepts a symbol.
