---
"@spinajs/configuration": minor
"@spinajs/configuration-db-source": minor
---

A row of the `configuration` table can hold a reference such as `aws-secrets://prod/mail` for a key whose schema refuses the text of a reference. Such a row was skipped at boot before. Now the source leaves a shared row alone when the protocol of its reference is registered, and `Configuration` loads the value once every source ran, as for a reference in a config file. The boot fails when the value cannot be loaded, or when the schemas refuse what it loads. A reference whose protocol is not registered is refused and skipped as before.

Before you upgrade, look for `configuration row ... refused` in the log of the last boot: a refused row whose value is a reference with a registered protocol is loaded from now on. It replaces the value of the config file, and it stops the boot when its value cannot be loaded or a schema refuses it. Correct such a row, or set its `Exposed` to `0`.

New in `FrameworkConfiguration`: `isReference(value)` resolves to `true` for a text `load()` replaces by what a registered protocol answers. A configuration source of your own asks it before it checks a value with `violationsAdded()`.
