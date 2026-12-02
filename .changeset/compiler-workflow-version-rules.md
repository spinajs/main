---
"@spinajs/compiler": patch
---

A `@Workflow` whose version is not an integer of at least 1, or whose name is empty, longer than 128 characters, padded with whitespace or holds control characters, is the build error `WF007` and is left out of the manifest: `@spinajs/workflow` refuses such a declaration when the application starts.
