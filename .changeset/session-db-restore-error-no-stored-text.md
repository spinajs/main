---
"@spinajs/session-provider-db": patch
---

`restore()` (and `touch()`) of a row whose `Data` does not decode no longer throws an error that quotes the stored `Data`. JSON.parse's `SyntaxError` and the Map reader's `TypeError` are rethrown with the same class and the fixed message `A session of <subject key> has Data that does not decode`, as the Redis store already does; the decoder's `InvalidArgument` is unchanged.
