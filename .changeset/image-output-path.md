---
"@spinajs/templates-image": patch
---

`ImageRenderer` always writes to the file named in the render call. A `path` in the screenshot options used to replace it for every render of that renderer; it now has no effect, as in `PdfRenderer`.
