---
"@spinajs/exceptions": patch
---

New `errorCode(err)` (the string `code` of a thrown value) and `isCrash(err)` (the `crash: true` contract of the durable fault model); neither throws on a throwing getter.
