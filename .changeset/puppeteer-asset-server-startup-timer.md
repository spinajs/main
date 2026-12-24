---
"@spinajs/templates-puppeteer": patch
---

The local asset server clears its startup timer once it listens. A script that renders one file and disposes its renderer no longer stays alive up to 10 seconds longer.
