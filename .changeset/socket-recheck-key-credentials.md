---
"@spinajs/authn": minor
"@spinajs/authn-keys": patch
"@spinajs/http-socket": minor
---

A socket that signs in with a JWS client assertion or an HTTP signature stays open past its first re-check. The re-check presented the single-use credential a second time, so the server closed the connection after `http.socket.auth.revalidateMs`. `AuthnCredentialSource` now tells the strategies when it accepted the credential, in the new optional `AuthnContext.acceptedAt`, and keeps that moment in the new optional `ISocketHandshake.acceptedAt`; `JwsAssertionStrategy` and `HttpSignatureStrategy` judge the credential's own times at that moment and claim no nonce again. A revoked or expired key and a disabled user still close the socket at the next re-check, and the same credential in another handshake is still refused.
