---
"@spinajs/templates-puppeteer": patch
---

`renderToFile()` of a PDF or image renderer passes `options.redact` to the template it compiles. A failed compile no longer writes the listed values into the renderer's error log lines, the `template.render` span and the `failed` progress message.
