---
'@spinajs/orm': minor
'@spinajs/authz-orm': patch
---

A `WriteObserver` can be registered for some writes: `@Injectable(WriteObserver, { when: (statement: WriteStatement) => statement.model === Invoice })`. The write capture resolves `Array.ofType(WriteObserver).for(statement)` for each model write, so an observer whose `when` rejects the statement is neither built nor asked, and a statement every observer's `when` rejects counts as taken by none (`db.WriteCapture.Required` refuses it). `when` gets the `WriteStatement` (`kind`, `model`, `query`) that `interest()` gets; `interest()` is unchanged. An observer registered through a factory or marked `@NewInstance()` now runs, built again for each statement; the plain list built such observers and left them out. authz-orm's `authz.orm.requireHistory` check asks the same list, so it never counts a history observer the capture does not hand the write to.
