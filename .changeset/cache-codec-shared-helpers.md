---
"@spinajs/cache": patch
---

`CacheValueNotSerializable` names the class of a refused value with `getTypeName()` of `@spinajs/di`, and takes the message of a failed serialization from `errorMessage()` of `@spinajs/exceptions`. An unnamed class now shows as `AnonymousClass#<n>` instead of an empty name.
