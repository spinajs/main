---
"@spinajs/util": minor
"@spinajs/authz-orm": patch
---

New function `callSite(skip, depth?)` in `@spinajs/util`: the stack frame of the nearest caller that `skip` does not match, for a message that names the line of the application. Frames of node, native code and `Promise.all()` are always skipped. The development warnings of `@spinajs/authz-orm` about an unguarded query use it instead of their own code.
