---
"@spinajs/di": minor
---

From the 3.x merge-up: two classes with one name and different sources are refused at registration under one key (#945); a class that declares `[ResolvesAsync]: true` resolves to `T | Promise<T>` in the types (#957).
