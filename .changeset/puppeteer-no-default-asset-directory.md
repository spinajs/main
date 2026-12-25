---
"@spinajs/templates-puppeteer": patch
---

`renderHtmlToFile()` without `assetBasePath` serves no local file to the page. It used to serve the directory of the output file, which for the PDF job of `@spinajs/queue-templates-pdf` is the temp directory of the machine. HTML whose relative URLs point next to the output file needs `assetBasePath` now. `LocalAssetServer.serve()` gets `undefined` in that case, so a subclass that overrides it must not pass that on to `express.static()`.
