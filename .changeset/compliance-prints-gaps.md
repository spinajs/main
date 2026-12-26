---
"@spinajs/compliance": minor
---

`spinajs compliance:evidence` prints one `gaps in <section>:` line per section that could not read or verify every trail. Before, only the `README.md` of the bundle said so. `writeEvidence()` returns these lines as `gaps`. The exit code is the same.
