---
"@spinajs/fs": minor
---

`withLocalCopies(from, temp, paths, work)` for a provider of your own that keeps its files elsewhere: it downloads the files, runs `work` on the local copies and deletes them, also when a step fails.
