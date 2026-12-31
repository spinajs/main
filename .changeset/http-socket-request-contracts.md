---
"@spinajs/http-socket-common": minor
"@spinajs/http-socket-client": minor
---

A socket contract can list what the server asks a client: the optional `requests` map, name to `[payload, result]`. `TypedSocketClient` gets a typed `handle()`, and `RequestName`, `RequestPayload` and `RequestResult` read the map. The map is compile-time only: the manifest, the generated client and the AsyncAPI document do not contain it.
