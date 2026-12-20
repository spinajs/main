# OneDrive provider

`fsOneDrive` is an `fs` provider that connects to Microsoft Graph with a client-secret credential. Configure it as an entry in `fs.providers` and resolve it by name like any other provider.

It is a work in progress: it reads files, but the operations that change the drive throw `MethodNotImplemented`. To write files, extend it as shown in [Extending the provider](02-extending-the-provider.md).

## How it works

1. `fsService.resolve()` (from `@spinajs/fs`) reads `fs.providers`, orders the entries by their `provider` key, and looks up the registered `fs` type whose class name equals the entry's `service` (`'fsOneDrive'`).
2. `DI.resolve(fsOneDrive, [entry])` creates the instance with the whole provider entry as `Options`. `@PerInstanceCheck()` returns the existing instance when one with the same `name` exists.
3. `fsOneDrive.resolve()` runs:
   1. creates `OneDriveCredentials`, a `ClientSecretCredential` from `tenantId`, `clientId` and `clientSecret`, with `fs.onedrive.aad_endpoint` as authority host;
   2. creates `Client` with `Client.initWithMiddleware()`, with `debugLogging` set from `debug`, `fs.onedrive.graph_endpoint` as base URL (the client adds `v1.0`) and an auth provider that requests a token for `GRAPH_SCOPE` (`https://graph.microsoft.com/.default`, read from the instance's class, so a subclass can redeclare it) on every Graph call. The token is sent to the `graph_endpoint` host, also when it is not a Microsoft Graph host.

   `TempFs` is not set in `resolve()`: it is looked up lazily from `fs-temp` when first used.
4. `fsService` publishes the instance itself under its `name`. Nothing wraps it.
5. Callers get it through `getFs('<name>')`, `@FileSystem('<name>')` or `DI.resolve('__file_provider__', ['<name>'])`.
6. Any file operation on the instance first runs the registered [middlewares](../fs/07-middlewares.md), then reaches a `doX` hook. A read hook calls Graph on the item's path, `/drives/{drive}/root:/{path}:`; a hook that would change the drive throws `MethodNotImplemented` with the message `fs onedrive provider does not implement '<method>' yet`. The probes that middlewares run (`ctx.exists()`, `ctx.isDir()`, `ctx.hasEntries()`) are read operations and work.

Boot fails when:

- `tenantId`, `clientId` or `clientSecret` is empty: `ClientSecretCredential` throws an `Error` in step 3.1.

No token is requested at boot. A wrong secret or tenant surfaces on the first file operation.

```mermaid
sequenceDiagram
  participant S as fsService
  participant DI
  participant O as fsOneDrive
  participant G as Graph Client
  S->>DI: resolve(fsOneDrive, [entry])
  DI->>O: new fsOneDrive(entry)
  DI->>O: resolve()
  O->>O: new ClientSecretCredential(tenantId, clientId, clientSecret)
  O->>G: Client.initWithMiddleware({ debugLogging, authProvider })
  S->>S: register the instance under entry.name
  Note over O,DI: TempFs is not resolved here: the first use of TempFs calls getFs('fs-temp')
```

## Configuration

Each OneDrive provider is one entry in `fs.providers`. `IOnedriveConfig` types the OneDrive-specific keys.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `fs.providers[].service` | `string` | none | `'fsOneDrive'` or the class name of a registered subclass | Selects the provider class |
| `fs.providers[].name` | `string` | none | unique provider name | Name used by `getFs()`, `@FileSystem()` and as `fsOneDrive.Name`; one instance per name |
| `fs.providers[].tenantId` | `string` | none | Entra ID tenant id or domain | Tenant of the app registration; required |
| `fs.providers[].clientId` | `string` | none | application (client) id | App registration id; required |
| `fs.providers[].clientSecret` | `string` | none | client secret value | App registration secret; required |
| `fs.providers[].drive` | `string` | none | Graph drive id | `driveRoot()` builds `/drives/{drive}` from it. Required unless a subclass overrides `driveRoot()` |
| `fs.providers[].debug` | `boolean` | `undefined` (off) | `true`, `false` | Passed as `debugLogging` to the Graph client |
| `fs.providers[].provider` | `string` | none | `'fs-temp'` | Not read by `fsOneDrive`; `fsService` creates the named provider first. Optional: `TempFs` is resolved lazily |
| `fs.onedrive.aad_endpoint` | `string` | `'https://login.microsoftonline.com/'` | URL | Authority host of the credential |
| `fs.onedrive.graph_endpoint` | `string` | `'https://graph.microsoft.com/'` | URL | Graph host; requests go to this URL plus `v1.0`, and the token is sent to its host. The token scope stays `GRAPH_SCOPE` |

`download()`, `metadata()`, `zip()` and `unzip()` stage files in a temp provider named exactly `fs-temp`. The name is hard-coded, but it is resolved on first use, so config order does not matter.

```ts
export default {
  fs: {
    providers: [
      { service: 'fsTemp', name: 'fs-temp', provider: 'fs-local' },
      {
        service: 'fsOneDrive',
        name: 'sharepoint-documents',
        provider: 'fs-temp',
        tenantId: process.env.AZURE_TENANT_ID,
        clientId: process.env.AZURE_CLIENT_ID,
        clientSecret: process.env.AZURE_CLIENT_SECRET,
        drive: 'b!x7Hk...',
        debug: false,
      },
    ],
  },
};
```

The provider requests the `https://graph.microsoft.com/.default` scope unless a subclass redeclares `GRAPH_SCOPE`, so the Graph application permissions granted to the app registration decide which drives it can reach.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `fsOneDrive` | Registered under the `fs` key (`@Injectable('fs')`) at import; `@PerInstanceCheck()`: one instance per `name` | `fsOneDrive` (read operations only) | Other `fs` providers: `fsNative`, `fsTemp` (`@spinajs/fs`), `fsS3`, `fsFTP` | Subclass it, decorate the subclass with `@Injectable('fs')` and `@PerInstanceCheck()`, set `service` to the subclass name. See [Extending the provider](02-extending-the-provider.md) |
| Graph client and credential | Protected fields `Client` and `OneDriveCredentials`, built in `fsOneDrive.resolve()`; not in DI | `Client.initWithMiddleware()` with a `ClientSecretCredential` | none shipped | Override `resolve()`, call `super.resolve()`, then replace `this.Client`. See [Change the Graph cloud or token](02-extending-the-provider.md#change-the-graph-cloud-or-token) |
| `FsMiddleware` | `Array.ofType(FsMiddleware)`, resolved on every top-level action | none | `AuthzFsMiddleware` and any registered middleware | Defined in [`@spinajs/fs`](../fs/07-middlewares.md); applies to `fsOneDrive` like to any provider |

Members a subclass can use:

| Member | Type | Meaning |
| --- | --- | --- |
| `Options` | `IOnedriveConfig` | The provider entry from `fs.providers`, including extra keys you add |
| `Client` | `Client` (`@microsoft/microsoft-graph-client`) | Authenticated Graph client, ready after `resolve()` |
| `OneDriveCredentials` | `ClientSecretCredential` | Credential behind `Client` |
| `TempFs` | `fs` | The `fs-temp` provider, for staging downloads |
| `FileInfo` | `FileInfoService` | Reads the metadata of a local file for `metadata()` |
| `getItem(path, select)` | `Promise<IDriveItem \| undefined>` | The drive item at a path, `undefined` when Graph answers 404 |
| `Logger` | `Log` | Logger named `fs-onedrive` |
| `driveRoot()` | `string` | Graph path of the drive, `/drives/{drive}`; throws `InvalidArgument` when `drive` is empty |
| `itemPath(path)` | `string` | Graph path of an item, `/drives/{drive}/root:/{path}:`; encodes each segment, so `#` and `?` stay in the name |
| `fsOneDrive.GRAPH_SCOPE` | `string` | `'https://graph.microsoft.com/.default'`; a subclass redeclares it to request another scope |

## Read operations

| Method | Behaviour |
| --- | --- |
| `exists` | `true` for a file or a folder, `false` when Graph answers 404 |
| `dirExists`, `isDir` | `true` when the item is a folder |
| `stat` | `IsFile`, `IsDirectory`, `Size`, `CreationTime`, `ModifiedTime`, `Version` (the `cTag`, which changes with the content) and `AdditionalData` (the drive item). `AccessTime` is always `undefined`. A missing item rejects with `IOFail` |
| `list` | Names of the children of a folder, every page of them |
| `hasEntries` | `true` when the folder has at least one child |
| `read`, `readStream` | The content; with an encoding, strings instead of bytes |
| `download` | Streams the content into `fs-temp` and returns the local path. The caller removes the file |
| `hash` | Hashes the content while it is streamed, without a local copy |
| `metadata` | Downloads the file to `fs-temp`, reads it with `FileInfoService` and removes the copy |
| `zip` | Downloads the sources to `fs-temp` and archives them there. The archive lands on `dstFs`, by default `fs-temp` |
| `unzip` | Downloads the archive to `fs-temp` and extracts it onto `dstFs`, by default `fs-temp` |

## Important behaviour

- The hooks behind `upload`, `write`, `writeStream`, `append`, `mkdir`, `rm`, `copy`, `move` and `rename` throw `MethodNotImplemented`; the promise of the public method rejects with it.
- `tmppath()` and `resolvePath()` are not supported: the drive has no local paths, so both throw `MethodNotImplemented`. Use the `fs-temp` provider.
- `signedUrl()` and `getSignedUrl()` are not supported and reject with `MethodNotImplemented`.
- `list()` returns the names of the children, not full paths, like `fsNative`.
- A missing item makes `exists()`, `dirExists()`, `isDir()` and `hasEntries()` return `false`. Every other failed Graph call rejects with `IOFail`.
- The temp provider name `fs-temp` is hard-coded and resolved lazily on first `TempFs` access; a missing provider throws `ResolveException` then, not at boot.
- The `Config` field (`@Config('fs.onedrive')`) holds the `{ aad_endpoint, graph_endpoint }` object, not provider options. Provider options come from `Options`.
- The auth provider calls `ClientSecretCredential.getToken()` on each Graph request and sends an empty token when the call returns `null`.

## Best practices

- Keep `clientSecret` out of config files: read it from `process.env` in the config entry.
- Declare an `fs-temp` provider: `download()`, `metadata()`, `zip()` and `unzip()` use it.
- Give each drive its own entry and `name`; `@PerInstanceCheck()` keeps one Graph client per name.
- Check for `MethodNotImplemented` in code that accepts any `fs` provider, until the operations you call are implemented.


## Examples

### Inject the OneDrive provider into a report service

```ts sample
import '@spinajs/fs-onedrive';
import { fs, FileSystem } from '@spinajs/fs';
import { MethodNotImplemented } from '@spinajs/exceptions';

export class QuarterlyReportPublisher {
  @FileSystem('sharepoint-documents')
  protected Documents: fs;

  public async publish(quarter: string, csv: string): Promise<boolean> {
    try {
      await this.Documents.write(`reports/${quarter}.csv`, csv, 'utf-8');
      return true;
    } catch (err) {
      if (err instanceof MethodNotImplemented) {
        // Register a subclass of fsOneDrive that implements write().
        return false;
      }
      throw err;
    }
  }
}
```

## Related

- [`@spinajs/fs`](../fs/README.md): provider contract, `fsService`, `getFs()`, `@FileSystem()`, temp provider and middlewares.
- [Extending the provider](02-extending-the-provider.md): implement the operations and swap the Graph client.
