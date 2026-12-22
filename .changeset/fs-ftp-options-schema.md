---
"@spinajs/fs-ftp": patch
---

`fsFTP` declares a schema for its `fs.providers` entry: an entry without `host` is refused instead of connecting to `localhost`, `port` must be 1 to 65535, `secure: 'true'` from an environment variable turns TLS on instead of being ignored, and `IFtpConfig` types `secure: 'implicit'` and a login without `user` or `password`.
