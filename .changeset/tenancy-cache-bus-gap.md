---
"@spinajs/tenancy-cache": patch
---

After a lost connection to the cache tag bus (Redis), a process forgets every tenant record at once. It served records changed meanwhile until `tenancy.registryCacheMs` ended.
