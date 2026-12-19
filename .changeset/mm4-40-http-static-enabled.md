---
"@spinajs/http": minor
---

From the 3.x merge-up (#952): an `http.Static` entry with `Enabled: false` is not mounted; any value but `true`, `false` or absent stops the start with `InvalidOption`.
