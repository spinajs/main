# Connect to a partner's FTP server over TLS

Add a partner's FTPS server to `fs.providers` as a named provider, so your code reads and writes it with the same `fs` API as local disk. With `secure: true` the login and every file transfer are encrypted, and a server that cannot be reached or verified stops the boot instead of failing on the first file.

## When to use

- A partner, bank or carrier exchanges files with you over FTP and requires FTPS.
- You want the connection checked once at startup, not discovered broken in a nightly job.
- Code should ask for `ftp-partner` and not care which server or credentials stand behind it.

## What you need

- Packages: `@spinajs/fs`, `@spinajs/fs-ftp`, `@spinajs/di`
- The server's host name, port, user and password from the partner. Keep the password out of committed files.
- A local provider named `fs-temp`: `fsFTP` downloads every file there before it reads, copies or hashes it. See [FTP provider](../01-ftp-provider.md#configuration).
- Outbound access from your host to the server's control port and its passive data ports: `basic-ftp` has no active mode.

## Steps

1. Install the packages.

```sh
npm install @spinajs/fs @spinajs/fs-ftp
```

2. Add the providers to a config file, eg. `config/fs.ts`. `secure: true` upgrades the connection with `AUTH TLS` (explicit FTPS) on the normal port. `fs-temp` is an `fsTemp` over a local folder, so forgotten temp files get deleted.

```ts sample
const config = {
  fs: {
    defaultProvider: 'local',
    providers: [
      { service: 'fsNative', name: 'local', basePath: './data/files' },
      { service: 'fsNative', name: 'fs-temp-local', basePath: './data/temp' },
      { service: 'fsTemp', name: 'fs-temp', provider: 'fs-temp-local', cleanup: true, maxFileAge: 3600 },
      {
        service: 'fsFTP',
        name: 'ftp-partner',
        host: 'ftp.partner.example',
        port: 21,
        user: 'acme-orders',
        password: process.env.PARTNER_FTP_PASSWORD,
        secure: true,
        logVerbose: false,
      },
    ],
  },
};

export default config;
```

| Key | What it does here |
| --- | --- |
| `service: 'fsFTP'` | Selects the FTP provider class. It is registered when `@spinajs/fs-ftp` is imported. |
| `secure` | `true` encrypts the control connection and, with `PBSZ 0` and `PROT P`, every data connection. The default `false` sends the password in clear text. |
| `port` | The control port. The default is `21`. |
| `logVerbose` | `true` logs every FTP command and reply to the `fs` logger at `debug`. Turn it on while you set up the connection. |

3. Import `@spinajs/fs-ftp` in the boot module and resolve `fsService`. The provider connects here, once. Then check that the folders the partner promised are there.

```ts sample
import { DI } from '@spinajs/di';
import { fsService, getFs } from '@spinajs/fs';
import '@spinajs/fs-ftp';

export async function boot(): Promise<void> {
  // rejects with IOFail('Cannot connect to ftp server: <reason>') when the server, login or certificate fails
  await DI.resolve(fsService);

  const partner = getFs('ftp-partner');

  for (const folder of ['incoming', 'outgoing']) {
    if (!(await partner.dirExists(folder))) {
      throw new Error(`Partner FTP server has no ${folder} folder`);
    }
  }
}
```

4. Use the provider anywhere with `getFs('ftp-partner')` or `@FileSystem('ftp-partner')`. [Exchange files with a partner over FTP](02-exchange-files-with-a-partner.md) shows the file flow.

## How it works

1. `fsService.resolve()` creates the providers one after another. For the `fsFTP` entry it calls `DI.resolve(fsFTP, [entry])`; the entry becomes `fsFTP.Options`.
2. `fsFTP.resolve()` creates one `basic-ftp` `Client` and calls `Client.access()` with `host`, `port`, `user`, `password` and `secure`.
3. With `secure: true` the client sends `AUTH TLS`, upgrades the socket, then sends `PBSZ 0` and `PROT P`, so file data is encrypted too.
4. Node's TLS checks the server certificate against its CA list and the `host` you configured. `fsFTP` passes no TLS options of its own.
5. Any failure becomes `IOFail('Cannot connect to ftp server: <reason>')`. `fsService.resolve()` does not catch it, so the application does not start.
6. On success the provider logs `Connected to ftp server at <host>:<port>` and is published under `ftp-partner`.

The whole flow, with a diagram, is in [FTP provider](../01-ftp-provider.md#how-it-works).

## Variations

- **Implicit FTPS on port 990.** Some older servers expect TLS from the first byte. `basic-ftp` takes `secure: 'implicit'`, and `fsFTP` passes the value through. `IFtpConfig` types `secure` as `boolean`, so write it in a plain JavaScript config file, and set the port: the default stays `21`.

  ```js
  { service: 'fsFTP', name: 'ftp-bank', host: 'ftps.bank.example', port: 990, user: 'acme', password: process.env.BANK_FTP_PASSWORD, secure: 'implicit' }
  ```

- **A partner with a private certificate authority.** Start Node with `NODE_EXTRA_CA_CERTS=/etc/ssl/partner-ca.pem`. Node adds that CA to the list it checks every TLS connection against, for the whole process.
- **Password from a secret store.** The entry is plain configuration, so a reference such as `password: 'docker-secret://partner_ftp'` works once a protocol for it is registered. See [Keep secrets out of config files](../../configuration/recipes/03-keep-secrets-out-of-files.md).
- **Several servers.** Add one entry per server, each with its own `name`. Each gets its own instance and connection. See [Several FTP servers](../01-ftp-provider.md#several-ftp-servers).
- **Reconnect after an idle drop.** The connection opens once, at boot. A subclass can reconnect when the server closed it: [Reconnect after the server drops an idle connection](../03-extending-the-ftp-provider.md#reconnect-after-the-server-drops-an-idle-connection).

## Pitfalls

- **The module is not imported.** `fsService` throws `Type fsFTP not registered, make sure all fs providers are registered`. Import `@spinajs/fs-ftp` before `fsService` resolves.
- **No `fs-temp` provider.** `@spinajs/fs` ships none. Without it every `read()`, `copy()`, `hash()` and `download()` on the FTP provider fails with `ResolveException('File provider fs-temp not registered ...')`. The boot itself succeeds.
- **A self-signed certificate.** There is no option to skip the certificate check or pass a CA in the entry. Add the CA with `NODE_EXTRA_CA_CERTS`, or ask the partner for a certificate from a public CA.
- **Connecting by IP address.** The certificate must name the `host` you configured. Use the host name printed in the certificate, not its IP.
- **A server without `AUTH TLS`.** With `secure: true` the server's refusal fails the boot. Do not fall back to `secure: false` silently: the password then travels in clear text.
- **The server is down at boot.** The application does not start. That is the point of the check; run the boot again later, or keep the FTP provider in a separate worker process.
- **SFTP.** An `sftp://` server speaks SSH, not FTP. `fsFTP` cannot connect to it.

## See also

- [FTP provider](../01-ftp-provider.md): every config key, the connection flow, the `fs-temp` requirement
- [Store files by purpose with named providers](../../fs/recipes/01-named-providers.md)
- [Exchange files with a partner over FTP](02-exchange-files-with-a-partner.md)
- [Send logs to different places per environment](../../log/recipes/02-route-logs-per-environment.md): turn on `debug` for the `fs` logger to see the `logVerbose` output
