---
"@spinajs/log": minor
---

From the 3.x merge-up (#1071): `JsonTarget` takes `stream: 'by-level'`, which writes warn, error, fatal and security entries to stderr and the other levels to stdout, as the console target does.
