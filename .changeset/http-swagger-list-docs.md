---
"@spinajs/http-swagger": minor
---

The document of a route with `@ExportRequest()` lists the media type of every registered `TabularRenderer` the route offers on its 200, and its 406 and 400. A builder made with `new OpenApiBuilder()` sets its `Renderers` itself before it documents such a route.
