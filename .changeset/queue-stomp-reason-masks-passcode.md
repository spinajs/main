---
"@spinajs/queue-stomp-transport": patch
---

The STOMP transport masks the configured `password` and `login`, and the login and passcode a `credentialProvider` or `options.connectHeaders` supplied, as `***` in every reason it logs or rejects with: connect and websocket errors, websocket close reasons, a broker's `ERROR` frame (which may echo the `CONNECT` frame's headers), the `stompjs` frame lines, and `beforeConnect`, websocket-factory and credential-provider failures. A credential is masked when it is 4 or more characters long, as written or percent-encoded, not in another form. A failing credential provider is logged with its redacted reason instead of the raw error object, and the first-connect rejection's cause carries that reason. A thrown object that is not an `Error` is reported as its type only, `[object Object]`, and rejects `resolve()` also when it cannot be turned into text (`Object.create(null)`), which left it pending.
