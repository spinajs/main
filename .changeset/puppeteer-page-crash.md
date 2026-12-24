---
"@spinajs/templates-puppeteer": patch
---

A render whose page crashes fails at once and logs `Page crashed - closing it`. It used to hang until `renderTimeout`.
