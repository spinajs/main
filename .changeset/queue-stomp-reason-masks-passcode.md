---
"@spinajs/queue-stomp-transport": patch
---

The STOMP transport masks the configured `password` and `login`, and the login and passcode a `credentialProvider` or `options.connectHeaders` supplied, as `***` in every reason it logs or rejects with: connect and websocket errors, websocket close reasons, a broker's `ERROR` frame (which may echo the `CONNECT` frame's headers), the `stompjs` frame lines, and `beforeConnect`, websocket-factory and credential-provider failures. A credential is masked when it is 4 or more characters long and as written; a percent-encoded or base64 form is not recognised. A failing credential provider is logged with its redacted reason instead of the raw error object, and the first-connect rejection's cause carries that reason. A thrown value that cannot be turned into text (`Object.create(null)`, a `toString` that throws) now rejects `resolve()` with `a thrown value that cannot be printed` instead of leaving it pending.
