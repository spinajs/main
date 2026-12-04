---
"@spinajs/cache": minor
"@spinajs/cache-http": minor
---

`Cache.versions(tags)` reads the current versions of tags, so a value computed in several steps can be stored under the versions read before each step. `@spinajs/cache-http` exports `ResponseReads`, the tags one response depends on with their first versions, which the validator of the next release keeps its entries under.
