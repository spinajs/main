---
"@spinajs/msgraph": patch
---

A connection to Microsoft Graph that cannot be made or breaks is a `GraphError` (502, `graph_code: 'connectionFailed'`) with the original error as its `cause`, no longer the `TypeError` of `fetch`. A `GraphTransport` of an application must throw the same.
