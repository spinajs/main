---
"create-spinajs": patch
---

When `git init` fails, the creator says so instead of "git is missing or the directory is inside another repository", and `initGit()` returns the new result `failed` instead of `skipped`.
