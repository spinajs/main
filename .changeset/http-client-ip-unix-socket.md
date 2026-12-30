---
"@spinajs/http": patch
---

A hop count in `http.trustProxy` also covers a proxy that reaches the app over a Unix socket or named pipe (`http.port` set to a path). `req.storage.realIp` is then the address the proxy forwards, and `requestOrigin()` reads its `X-Forwarded-Proto` and `X-Forwarded-Host`. An application behind such a proxy needs `trustProxy: 1`, or the number of its proxies: a list of addresses cannot match a socket, which has none.
