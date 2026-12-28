---
"@spinajs/templates-puppeteer": patch
---

`renderTimeout` also ends a render whose page hangs while its screenshot is taken. Such a render, and every other render on the same browser, waited until `args.protocolTimeout` (180 s by default) before.
