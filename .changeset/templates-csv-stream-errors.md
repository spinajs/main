---
"@spinajs/templates-csv": patch
---

A CSV render whose `data` is a stream now rejects when the stream fails or closes early. Before, the error was thrown as an uncaught exception, or the render never settled.
