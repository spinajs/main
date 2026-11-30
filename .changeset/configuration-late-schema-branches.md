---
'@spinajs/configuration': patch
---

A schema registered after boot checks the branch values of its module again (a branch it refuses is refused alone), and it and `mergeSource()` make the next read check a provider's values again.
