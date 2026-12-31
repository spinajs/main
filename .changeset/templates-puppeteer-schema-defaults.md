---
"@spinajs/templates-puppeteer": patch
---

`puppeteerRendererSchema(section)` checks a renderer's options section and fills its defaults; `PuppeteerRenderer` no longer falls back to built-in timeouts, so a custom renderer registers the schema for its own key, and the duplicate `templates.pdf` config file is gone.
