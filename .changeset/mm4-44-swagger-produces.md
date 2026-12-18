---
"@spinajs/http-swagger": minor
---

From the 3.x merge-up (#966): Breaking: a route's `@produces <media-type>` tags replace `application/json` on its 2xx responses in the document, and a value that is not one concrete media type makes the request for the document answer 500 and log an error naming the controller, the route and the value.
