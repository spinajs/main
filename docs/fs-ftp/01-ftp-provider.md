# FTP provider

`fsFTP` is a file provider that stores files on an FTP or FTPS server. Add it to `fs.providers` with `service: 'fsFTP'`, then get it by its `name` anywhere you would use a local provider.

## How it works

1. Importing `@spinajs/fs-ftp` runs `@Injectable('fs')` and `@PerInstanceCheck()` on `fsFTP`. The class is registered under the `fs` token, next to `fsNative`, `fsTemp` and any other provider.
2. `FsBootstrapper.bootstrap()` (from `@spinajs/fs`) registers the `__file_provider__` factory that `getFs()` and `@FileSystem()` call.
3. `fsService.resolve()` reads `fs.providers`. Entries with the same `name` collapse; the last one wins.
4. `fsService` finds the type registered under `fs` whose class name equals `service` (`'fsFTP'`). No match throws `ResolveException('Type fsFTP not registered ...')`: you did not import `@spinajs/fs-ftp`.
5. The entry is checked against the options schema of `fsFTP`; a bad entry throws `InvalidConfiguration` with the path, the entry name and the key, and nothing connects. `fsService` calls `DI.resolve(fsFTP, [options])` with the checked copy, defaults filled in. It becomes `fsFTP.Options`.
6. `fsFTP.resolve()` creates a `basic-ftp` `Client`, routes its log to the `fs` logger, and calls `Client.access()` with `host`, `port`, `user`, `password` and `secure`.
7. On success it logs `Connected to ftp server at <host>:<port>` at `info` and installs a `trackProgress()` handler that logs every transfer at `debug`.
8. On failure it throws `IOFail('Cannot connect to ftp server: <reason>')`. `fsService.resolve()` fails with it, so the application does not boot.
9. `fsService` publishes the instance itself in the `__file_provider_instance__` map under its `name`. Nothing wraps it; registered [middlewares](04-middlewares-on-the-ftp-provider.md) run inside its methods.
10. Your code gets the published instance with `getFs('<name>')`, `@FileSystem('<name>')`, the helper functions of `@spinajs/fs` with `'<name>'`, or an `fs://<name>/<path>` URI.

```mermaid
sequenceDiagram
  participant App as Application bootstrap
  participant Svc as fsService
  participant DI as DI container
  participant Ftp as fsFTP
  participant Srv as FTP server
  App->>Svc: DI.resolve(fsService)
  Svc->>DI: getTypes(fs), find class named service
  Svc->>DI: resolve(fsFTP, [config])
  DI->>Ftp: new fsFTP(config), resolve()
  Ftp->>Srv: Client.access(host, port, user, password, secure)
  Srv-->>Ftp: logged in
  Ftp-->>Svc: instance
  Svc->>DI: asMapValue('__file_provider_instance__', name)
  Svc-->>App: instance published as is
```

## Configuration

Each FTP provider is one entry in `fs.providers`.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `fs.providers[].service` | `string` | none | `'fsFTP'`, or the class name of an `fsFTP` subclass | Selects the class `fsService` instantiates |
| `fs.providers[].name` | `string` | none | unique across providers | Provider name for `getFs()`, `@FileSystem()` and `fs://` URIs; also the `fsFTP.Name` |
| `fs.providers[].host` | `string` | required | host name or IP, not empty | FTP server address |
| `fs.providers[].port` | `number` | `21` | integer, `1` to `65535` | FTP control port. Set it for `secure: 'implicit'`, whose usual port is `990` |
| `fs.providers[].user` | `string` | none | | Login user. Without it `basic-ftp` logs in as `anonymous` |
| `fs.providers[].password` | `string` | none | | Login password; `basic-ftp` masks it as `PASS ###` in the command log. Without it `basic-ftp` sends `guest`, also for a named `user` |
| `fs.providers[].secure` | `boolean` or `'implicit'` | `false` | `true`, `false`, `'implicit'` | `true` upgrades the control connection with `AUTH TLS` (explicit FTPS); `'implicit'` speaks TLS from the first byte |
| `fs.providers[].logVerbose` | `boolean` | `false` | `true`, `false` | `true` logs every FTP command and response to the `fs` logger at `debug`; see [Important behaviour](#important-behaviour) |
| `fs.providers[].provider` | `string` | none | another provider's `name` | `fsService` creates that provider first; `fsFTP` does not use it |
| `fs.defaultProvider` | `string` | none | a provider `name` | Set it to the FTP provider's name to make the `@spinajs/fs` helpers use FTP when no provider is passed |

A string from an environment variable is converted: `port: '2121'` and `secure: 'true'` work. A key that is left out, `undefined` or `null` gets its default. A key the table does not list is logged as a warning and passed on.

`fsFTP` also needs a provider named **`fs-temp`**. Every download, `read()`, `copy()`, cross-provider `move()`, `zip()` and `unzip()` goes through a local temp file on it. `zip()` and `unzip()` without `dstFs` default to this `TempFs`. `@spinajs/fs` ships no default `fs-temp` entry; configure it yourself.

```ts
fs: {
  defaultProvider: 'local',
  providers: [
    { service: 'fsNative', name: 'fs-temp', basePath: '/var/app/temp' },
    {
      service: 'fsFTP',
      name: 'ftp-partner',
      host: 'ftp.partner.example',
      port: 21,
      user: 'reports',
      password: process.env.PARTNER_FTP_PASSWORD,
      secure: true,
      logVerbose: false,
    },
  ],
}
```

Type a config object with the exported `IFtpConfig` interface when you build it in code. `new fsFTP(options)` checks nothing; pass the options through `checkOptions(fsFTP, options)` from `@spinajs/configuration` first. It throws for a missing `host` and fills the defaults.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| FTP file provider | `fs` (registered as the string `'fs'`, which is the same key as the `fs` class), by `@Injectable('fs')` at import. `@PerInstanceCheck()`: one instance per `name` | `fsFTP` | `fsNative`, `fsTemp` (`@spinajs/fs`), `fsS3` (`@spinajs/fs-s3`), `fsOneDrive` (`@spinajs/fs-onedrive`) | Subclass it, register the subclass under `fs` and set `service` to its class name: [Extending the FTP provider](03-extending-the-ftp-provider.md) |
| Temp file storage | Provider named `fs-temp`, looked up through `getFs('fs-temp')` by the `@FileSystem('fs-temp')` getter on every access | Whatever `fs-temp` entry you configure | `fsNative`, or `fsTemp` with a local backend for automatic cleanup | Configure another provider under the name `fs-temp`. It must return local absolute paths from `tmppath()` and support `writeStream()` |
| Middlewares | `FsMiddleware` (`@spinajs/fs`), resolved as `Array.ofType(FsMiddleware)` on every top-level action | `ReadOnlyFsGuard` of `@spinajs/fs`, which acts only on a `ReadOnly` provider | `AuthzFsMiddleware` (`@spinajs/authz-fs`, `order` `100`) | `@Injectable(FsMiddleware)`: [Middlewares on the FTP provider](04-middlewares-on-the-ftp-provider.md), [`FsMiddleware`](../fs/07-middlewares.md) |
| Logger | `@Logger('fs')`, shared with every other provider | `@spinajs/log` | | Route the `fs` logger with logger rules |
| File info | `FileInfoService`, `@Autoinject()` into `fsFTP.FileInfo` | `DefaultFileInfo` | | `metadata()` downloads the file to `fs-temp` and passes the temp copy to `getInfo()` |

### Several FTP servers

`@PerInstanceCheck()` makes `fsFTP.__checkInstance__()` compare `Name` with the creation options. Each `fs.providers` entry with its own `name` gets its own `fsFTP`, its own `Client` and its own connection.

```ts sample
import { FileSystem, fs } from '@spinajs/fs';
import '@spinajs/fs-ftp';

// fs.providers holds two fsFTP entries, named 'ftp-partner' and 'ftp-archive'
export class ReportDistributor {
  @FileSystem('ftp-partner')
  protected Partner: fs;

  @FileSystem('ftp-archive')
  protected Archive: fs;

  public async distribute(day: string, csv: string) {
    await this.Partner.write(`incoming/${day}.csv`, csv, 'utf-8');
    await this.Archive.write(`reports/${day.slice(0, 4)}/${day}.csv`, csv, 'utf-8');
  }
}
```

## Important behaviour

- The connection opens in `resolve()`, at application boot. A server that is down at boot stops the application with `IOFail`.
- There is no reconnect. Once the connection is closed, every later call fails with the `basic-ftp` error `Client is closed because ...` until the process restarts, and `exists()` and `dirExists()` answer `false`. The connection closes when:
  - the server drops it, for example after an idle period;
  - a command or a transfer gets no data for 30 seconds, the `basic-ftp` default (an idle connection has no timeout on the client side);
  - two calls run at the same time, a call follows a `readStream()` whose transfer is not over, or such a stream is destroyed before its end: see [File operations](02-file-operations.md#important-behaviour).

  [Reconnect after the server drops an idle connection](03-extending-the-ftp-provider.md#reconnect-after-the-server-drops-an-idle-connection) shows a subclass that opens it again.
- `dispose()` closes the FTP connection, so `DI.dispose()` releases it.
- `logVerbose: true` routes every FTP command and response to the `fs` logger at `debug` instead of `console`. Without it, FTP commands are not logged.
- Transfer progress is logged at `debug` for every chunk `basic-ftp` reports: file name, bytes of this transfer and bytes overall.
- `@FileSystem('fs-temp')` is a getter. `fsFTP` reads `fs-temp` on every operation, so `fs-temp` does not need to be resolved before the FTP provider.

## Best practices

- Keep the password out of the config file: read it from `process.env` in your `FrameworkConfiguration` subclass.
- Give every FTP server its own provider `name`; never reuse a name to point at a second server, because the last entry silently wins.
- Point `fs-temp` at a local disk with enough space for the largest file you download: every `read()` writes the whole file there first.
- Use `fsTemp` with `cleanup: true` over a local `fsNative` as `fs-temp` when you call `download()` yourself, so forgotten temp files get deleted.

## Patterns and antipatterns

```ts
// Don't: fsFTP.download() returns a local temp path, and resolvePath() cannot map an FTP path to one
const local = ftp.resolvePath('incoming/order.xml');

// Do
const local = await ftp.download('incoming/order.xml');
```

```ts
// Don't: fs-temp backed by FTP; fsFTP.tmppath() throws MethodNotImplemented
providers: [
  { service: 'fsFTP', name: 'ftp', host: 'ftp.example.com', user: 'app', password: 'secret' },
  { service: 'fsTemp', name: 'fs-temp', provider: 'ftp' },
]

// Do: fs-temp on local disk
providers: [
  { service: 'fsFTP', name: 'ftp', host: 'ftp.example.com', user: 'app', password: 'secret' },
  { service: 'fsNative', name: 'fs-temp-local', basePath: '/var/app/temp' },
  { service: 'fsTemp', name: 'fs-temp', provider: 'fs-temp-local', cleanup: true, maxFileAge: 3600 },
]
```

## Examples

### Send invoices to an accounting FTP server over FTPS

```ts sample
import { DI } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { getFs } from '@spinajs/fs';
import '@spinajs/fs-ftp';

export class AccountingConfiguration extends FrameworkConfiguration {
  protected onLoad() {
    return {
      fs: {
        defaultProvider: 'local',
        providers: [
          { service: 'fsNative', name: 'local', basePath: '/var/app/files' },
          { service: 'fsNative', name: 'fs-temp-local', basePath: '/var/app/temp' },
          { service: 'fsTemp', name: 'fs-temp', provider: 'fs-temp-local', cleanup: true, maxFileAge: 3600 },
          {
            service: 'fsFTP',
            name: 'ftp-accounting',
            host: 'ftp.accounting.example',
            port: 21,
            user: 'invoices',
            password: process.env.ACCOUNTING_FTP_PASSWORD,
            secure: true,
          },
        ],
      },
    };
  }
}

DI.register(AccountingConfiguration).as(Configuration);

export async function sendInvoice(invoiceNo: string, localPdfPath: string) {
  const accounting = getFs('ftp-accounting');
  await accounting.upload(localPdfPath, `invoices/${invoiceNo}.pdf`);
  return accounting.exists(`invoices/${invoiceNo}.pdf`);
}
```

### Resolve the provider directly from the container

```ts sample
import { DI } from '@spinajs/di';
import { fs } from '@spinajs/fs';
import { fsFTP } from '@spinajs/fs-ftp';

export async function partnerFtp(): Promise<fs> {
  const ftp = await DI.resolve<fs>('__file_provider__', ['ftp-partner']);

  if (!(ftp instanceof fsFTP)) {
    throw new Error('ftp-partner is not an FTP provider');
  }

  return ftp;
}
```

`instanceof fsFTP` always holds for a provider whose `service` is `fsFTP` or a subclass of it: nothing wraps the instance.

## Related

- [File operations](02-file-operations.md): what each `fs` method does on FTP.
- [Extending the FTP provider](03-extending-the-ftp-provider.md): subclass `fsFTP` and select it with `service`.
- [`@spinajs/fs`](../fs/README.md): `fsService`, `getFs()`, `@FileSystem()`, `fsNative` and `fsTemp`.
