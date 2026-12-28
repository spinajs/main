---
'@spinajs/queue-templates-pdf': patch
---

`RenderPdfJob` logs a failed progress write as `Cannot save the progress of the render` with the error as a field, so the stack is kept.
