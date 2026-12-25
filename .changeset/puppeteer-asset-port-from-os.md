---
"@spinajs/templates-puppeteer": patch
"@spinajs/templates-pdf": patch
"@spinajs/templates-image": patch
---

`static.portRange` of a Puppeteer renderer is `[]` by default: the OS assigns the port of the local asset server. The old default `[3000, 4000]` contains a port that Chromium refuses to open, and a render that picked it lost all its images, fonts and styles. Set the range yourself where only fixed ports are allowed.
