---
"@spinajs/principal": minor
"@spinajs/authn": minor
"@spinajs/authz": minor
"@spinajs/authn-session": minor
"@spinajs/http-socket": minor
"@spinajs/tenancy-http": major
---

`@spinajs/authn/contracts` and `@spinajs/authz` re-export `AuthnFacts` with its new optional member `tenant`. A session is bound to the tenant scope it is issued, rotated, elevated or reissued in (`AuthnFacts.tenant`); `elevate` refuses a pending session inside another tenant than the one it was issued in. `TenantMiddleware` and the socket handshake refuse a session of another tenant, of all tenants or of none (BREAKING for applications with tenancy: sessions issued before this release are refused inside a tenant). `SocketConnectionContext.restorable` lets a connection context refuse a socket that comes back through connection state recovery; `TenantSocketContext` admits its tenant again.
