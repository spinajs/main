---
"@spinajs/msgraph": patch
---

A connection to Microsoft Graph that cannot be made or breaks is a `GraphError` (502, `graph_code: 'connectionFailed'`) whose `cause` holds the name and the code of the failure, no longer the `TypeError` of `fetch`. A `GraphTransport` of an application must throw the same. The message of a `timeout` or `connectionFailed` no longer says that Microsoft Graph refused the request, and Graph's own error code can no longer be one of the two. The `TypeError` of a request that `fetch` refuses to send no longer quotes the header or the URL.
