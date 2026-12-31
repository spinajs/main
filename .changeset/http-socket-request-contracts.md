---
"@spinajs/http-socket-common": minor
"@spinajs/http-socket-client": minor
"@spinajs/manifest": minor
"@spinajs/compiler": minor
"@spinajs/client": minor
"@spinajs/asyncapi": minor
---

A socket contract can list what the server asks a client: the optional `requests` map, name to `[payload, result]`. `TypedSocketClient` gets a typed `handle()`, and `RequestName`, `RequestPayload` and `RequestResult` read the map. `spinajs build` records it in `socketContracts`, `manifest:diff` compares it, and the generated client and the AsyncAPI document contain it. A contract without `requests` gives the same output as before.
