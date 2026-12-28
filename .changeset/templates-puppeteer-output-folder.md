---
"@spinajs/templates-puppeteer": patch
"@spinajs/templates-pdf": patch
"@spinajs/templates-image": patch
---

PDF and image renders create the missing folders of the output path, like the other template engines. Before, a render into a folder that does not exist failed with `ENOENT`.
