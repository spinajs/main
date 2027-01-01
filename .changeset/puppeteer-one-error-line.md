---
"@spinajs/templates-puppeteer": patch
---

A failed PDF or image render writes one error line, `Error rendering to file <file>`. The second line with the same error, `Error during rendering for <file>`, is gone: change an alert that looks for it.
