---
"@spinajs/configuration-http": major
---

`ConfigEntryValidator` is a service that checks a `Value` or `Default` against the type, the meta and the registered schema of its entry. `PATCH /configuration/:slug` and `ConfigFileUploads` inject it, and your own routes can too.

Breaking:

- `validateEntryValue(validator, entry, field, value)` is removed. Inject the service and call `check(entry, field, value)`; it returns the same message or `null`. `field` is `'Value'` or `'Default'`, no longer any string.
- The protected `Validator` (`DataValidator`) of `ConfigurationController` and `ConfigFileUploads` is now `EntryValidator` (`ConfigEntryValidator`). A subclass that needs the `DataValidator` injects it itself. The compiler reports a leftover `this.Validator` in a subclass of `ConfigFileUploads`, but not in one of `ConfigurationController`, where the call fails with a `TypeError` when a request comes: search for it. The same is true for the `Log` that `ConfigurationController` no longer has.
