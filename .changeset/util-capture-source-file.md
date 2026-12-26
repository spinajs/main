---
"@spinajs/util": minor
"@spinajs/orm": major
"@spinajs/http": major
"@spinajs/http-socket": patch
---

`captureSourceFile(skip)` of `@spinajs/util` gives the file a decorator is used in. It replaces `captureSourceFile` of `@spinajs/orm` and `captureControllerSourceFile` of `@spinajs/http`, which are removed.

Migration: import `captureSourceFile` from `@spinajs/util`. In place of `captureControllerSourceFile()` pass the names of the files your decorator is written in, such as `captureSourceFile(['decorators.ts', 'decorators.js'])`.
