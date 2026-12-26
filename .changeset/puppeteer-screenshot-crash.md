---
"@spinajs/templates-puppeteer": patch
---

A render whose page crashes while `page.screenshot()` runs fails at once. It used to hang for up to `args.protocolTimeout` (180 s by default), and the other renders on the same browser with it.
