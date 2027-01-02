---
"@spinajs/authz-convert": patch
---

`spinajs-authz-convert` accepts `--option=value`, and refuses an unknown option or a missing value with the message of `parseArgs` of Node. An empty `--db=`, `--src=` or `--out=` is refused too. An unknown short option such as `-x` is refused instead of read as a config dir; write a value that starts with `-` as `--out=-dir`. Exit codes do not change.
