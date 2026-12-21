---
"@spinajs/msgraph": patch
---

A refused access token is dropped again by the next refused request when the first drop failed. A next link of Graph that the list search of `shares.resolve()` refuses is a `GraphError` (502, `graph_code: 'listSearchLinkRefused'`) instead of a 400.
