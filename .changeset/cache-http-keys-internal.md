---
"@spinajs/cache-http": minor
---

`@spinajs/cache-http` no longer exports `ResponseCacheKeys` and its types `ResponseCacheRoute`, `ResponseCacheRequest` and `ResponseCacheKeyAnswer`: only the package computes the key of a stored reply. To add a value to that key, register a `ResponseCacheKeyPart`. To drop stored replies, invalidate their tags.

**Breaking** for code written against an earlier build that imports one of these names. They have no replacement.
