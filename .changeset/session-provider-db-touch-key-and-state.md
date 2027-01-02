---
"@spinajs/session-provider-db": patch
---

`DbSessionStore.touch` matches the stored row on the session key and `State`, as `SessionProvider` says and the other stores do. It no longer asks for the same impersonator: a session passed without it, or with another one, renews the row instead of answering `false`, and the stored `ImpersonatorId` stays as it is. `SessionIssuer` always passes the session it has just read, so an application sees no difference. A damaged `ImpersonatorId` still ends the session; `touch` of such a row now logs the warning that `restore` logs.
