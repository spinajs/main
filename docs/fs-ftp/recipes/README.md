# fs-ftp recipes

Tasks specific to the FTP provider: connecting over TLS and exchanging files with a partner within FTP's limits. For providers, middlewares and temp files in general, see the [`@spinajs/fs` recipes](../../fs/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Connect to a partner's FTP server over TLS](01-connect-over-ftps.md) | A partner gives you an FTPS server and you want it checked at boot and reachable by name |
| [Exchange files with a partner over FTP](02-exchange-files-with-a-partner.md) | You deliver files the partner must not see half-written and collect their replies exactly once |
