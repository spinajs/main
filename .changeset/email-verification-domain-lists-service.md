---
'@spinajs/email-verification': major
---

`DomainLists` is a new service that keeps the stored domain lists in memory and refreshes them. `ListVerifier` and `DnsVerifier` share it, and a verifier of your own can inject it. An application that replaces `ListVerifier` in `emailVerification.verifiers` now loads the lists once and runs one refresh timer. `DnsVerifier` used to create the shipped `ListVerifier` as well, with its own copy and timer.

**Breaking:** `match()`, `refresh()` and `reload()` moved from `ListVerifier` to `DomainLists`, with the same arguments, and so did the protected members of the refresh.

- Code that calls them: resolve or inject `DomainLists` instead, also in tests that call `reload()` after a list write.
- A subclass of `ListVerifier` that overrides `match()`, `refresh()` or `reload()`: move the override to a subclass of `DomainLists` and register it with `DI.register(OwnLists).as(DomainLists)`. The old override still compiles, unless it is marked `override`, but nothing calls it.
- A subclass of `DnsVerifier`: the protected `Lists` is a `DomainLists`.

The configuration does not change: `ListVerifier` stays the name in `emailVerification.verifiers`.
