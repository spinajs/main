---
"@spinajs/log": patch
---

`FallbackGroupTarget` disposes its targets one after another, so entries that a target gives up in its final flush are written by the next target instead of being lost.
