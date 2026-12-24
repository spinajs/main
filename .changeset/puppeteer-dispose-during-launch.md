---
"@spinajs/templates-puppeteer": patch
---

Disposing a renderer while its Chromium is still launching waits for the launch and closes the browser. It used to stay running and kept the process alive.
