---
"@spinajs/orm-mssql": patch
---

Behaviour change: `Options.TrustServerCertificate` now defaults to `false`, so a connection to a SQL Server with a self-signed or otherwise untrusted certificate fails at connect. Pass the CA in `Options.CryptoCredentialsDetails: { ca }`, or set `Options.TrustServerCertificate: true` for a local server.
