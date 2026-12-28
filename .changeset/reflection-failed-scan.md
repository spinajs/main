---
"@spinajs/reflection": patch
---

A directory scan that meets a file it cannot load rejects with a `ReflectionException` naming that file, with the original error as its `cause`, and a failed scan is no longer cached: the next read scans again.
