---
'@spinajs/authz-orm': patch
---

`AncestorObserver`, `ColumnChangeObserver` and `ResourceHistoryGuard` are registered with `@Injectable(WriteObserver, { when })` for the writes of `@AccessResource` models and their subclasses only, so a write of another model neither builds nor asks them. The condition reads only the resource registry, when the statement runs, so a model registered after a builder was made is still handled. Each observer keeps its checks in `interest()` (the written columns, `{ changelog: false }`, `authz.orm.requireHistory`), so it behaves as before for the writes it is listed for; a registration of one of them made without the `when` (a subclass, a re-registration) does not inherit the condition and is asked about every write, as before.
