---
"@spinajs/compiler": patch
---

`spinajs doctor --config` skips an entry of `db.Connections` that is no object, such as `null`. Before, every SQL rule stopped with `Rule SQL001 failed: Cannot read properties of null (reading 'Name')` and reported nothing else.
