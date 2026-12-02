---
"@spinajs/util": minor
---

New helpers for a package that prints a configured server in logs and errors: `loggableEndpoint` and `loggableReason` (until now byte copies in six transport and log packages), `loggableHost` (`scheme://host:port`, an IPv6 host in brackets), `redactSecrets` (each credential, raw and percent-encoded, masked), `isHostName` (refuses a host with userinfo, a scheme, a port, a path or a query before a resolver sees it) and `hasBrokenUserinfo` (a URL whose unencoded `/`, `?` or `#` in the password makes `url.parse()` dial a piece of it). See `docs/util/16-endpoints-in-logs.md`.
