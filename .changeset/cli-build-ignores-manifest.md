---
"@spinajs/cli": patch
---

`spinajs build` no longer reads the manifest it is about to write: with `system.manifest.mode` `prefer` or `require` it also builds when the manifest is missing, was edited, or lists a command class that is gone.
