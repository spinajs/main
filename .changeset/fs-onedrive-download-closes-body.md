---
"@spinajs/fs-onedrive": patch
---

`download()`, and `metadata()`, `zip()`, `unzip()`, `append()` and a `copy()` or `move()` to another provider on top of it, close the connection to Graph when the temp file in `fs-temp` cannot be opened. Before, the response body was left open.
