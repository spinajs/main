---
"@spinajs/authn": minor
"@spinajs/authn-token": patch
"@spinajs/authn-keys": patch
"@spinajs/authn-cache": minor
---

`CredentialChange` gains a fourth form, `{ kind: 'all' }`: changes may have been missed, so a credential cache drops every entry; `credentialChangeTags` answers `[]` for it. The token validation cache of `@spinajs/authn-token` and the key cache of `@spinajs/authn-keys` empty themselves on it, and a validation or key read that started before it stores nothing. `@spinajs/authn-cache` delivers it to its own process when its first subscription to the tag bus is live, after a failed start too, so a credential revoked elsewhere while a process starts is not accepted there; `publish({ kind: 'all' })` empties the caches of the calling process only and puts nothing on the tag bus.

Application code that narrows `change.kind` exhaustively (a `switch` with a `never` check, or `change.id` read after ruling out `'identity'`) stops compiling and needs a case for `'all'`. A listener that handles only some kinds, or invalidates `credentialChangeTags(change)` (`[]` for `'all'`), still compiles and drops nothing on `'all'`: give it the same case. Nothing is removed or renamed.
