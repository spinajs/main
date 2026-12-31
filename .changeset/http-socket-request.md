---
"@spinajs/http-socket": minor
"@spinajs/http-socket-client": minor
"@spinajs/http-socket-common": minor
---

The server can ask a client and wait for the answer: `SocketHub.request(connectionId, name, payload, { timeoutMs })` on the server, `client.handle(name, handler)` on the client. A missing connection, a closed one, a timeout and an error of the client reject with a `SocketException`. New wire event `ask` and guard `isCommandReply()`; the protocol version stays 1, and a client without the event runs the request into its timeout.
