# OneDrive provider

`fsOneDrive` is an `fs` provider that connects to Microsoft Graph with a client-secret credential. Configure it as an entry in `fs.providers` and resolve it by name like any other provider.

It implements the whole `fs` contract except `tmppath()`, `resolvePath()` and `signedUrl()`: see [Operations](#operations).

## How it works

1. `fsService.resolve()` (from `@spinajs/fs`) reads `fs.providers`, orders the entries by their `provider` key, and looks up the registered `fs` type whose class name equals the entry's `service` (`'fsOneDrive'`).
2. The entry is checked against the options schema of `fsOneDrive` (see [Configuration](#configuration)); the instance gets a checked copy with the defaults filled in.
3. `DI.resolve(fsOneDrive, [options])` creates the instance with that copy as `Options`. `@PerInstanceCheck()` returns the existing instance when one with the same `name` exists.
4. `fsOneDrive.resolve()` runs:
   1. creates `OneDriveCredentials`, a `ClientSecretCredential` from `tenantId`, `clientId` and `clientSecret`, with `fs.onedrive.aad_endpoint` as authority host;
   2. creates `Client` with `Client.initWithMiddleware()`, with `debugLogging` set from `debug`, `fs.onedrive.graph_endpoint` as base URL (the client adds `v1.0`) and an auth provider that requests a token for `GRAPH_SCOPE` (`https://graph.microsoft.com/.default`, read from the instance's class, so a subclass can redeclare it) on every Graph call. The token is sent to the `graph_endpoint` host, also when it is not a Microsoft Graph host.

   `TempFs` is not set in `resolve()`: it is looked up lazily from `fs-temp` when first used.
5. `fsService` publishes the instance itself under its `name`. Nothing wraps it.
6. Callers get it through `getFs('<name>')`, `@FileSystem('<name>')` or `DI.resolve('__file_provider__', ['<name>'])`.
7. Any file operation on the instance first runs the registered [middlewares](../fs/07-middlewares.md), then reaches a `doX` hook. The hook calls Graph on the item's path, `/drives/{drive}/root:/{path}:`. The probes that middlewares run (`ctx.exists()`, `ctx.isDir()`, `ctx.hasEntries()`) are answered by Graph too.

Boot fails with `InvalidConfiguration`, which names the entry and the key but no value, when `tenantId`, `clientId` or `clientSecret` is missing or empty, or when any key has a value outside its allowed values below.

No token is requested at boot. A wrong secret or tenant surfaces on the first file operation.

```mermaid
sequenceDiagram
  participant S as fsService
  participant DI
  participant O as fsOneDrive
  participant G as Graph Client
  S->>S: checkOptions(fsOneDrive, entry)
  S->>DI: resolve(fsOneDrive, [options])
  DI->>O: new fsOneDrive(options)
  DI->>O: resolve()
  O->>O: new ClientSecretCredential(tenantId, clientId, clientSecret)
  O->>G: Client.initWithMiddleware({ debugLogging, authProvider })
  S->>S: register the instance under entry.name
  Note over O,DI: TempFs is not resolved here: the first use of TempFs calls getFs('fs-temp')
```

## Configuration

Each OneDrive provider is one entry in `fs.providers`. `IOnedriveConfig` types the OneDrive-specific keys, and an options schema on the class checks them. Numbers and booleans may be strings from environment variables. `null` counts as a key that is not set. A key the schema does not know is logged as a warning and passed on.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `fs.providers[].service` | `string` | none | `'fsOneDrive'` or the class name of a registered subclass | Selects the provider class |
| `fs.providers[].name` | `string` | none | unique provider name | Name used by `getFs()`, `@FileSystem()` and as `fsOneDrive.Name`; one instance per name |
| `fs.providers[].tenantId` | `string` | none | Entra ID tenant id or domain, not empty | Tenant of the app registration; required |
| `fs.providers[].clientId` | `string` | none | application (client) id, not empty | App registration id; required |
| `fs.providers[].clientSecret` | `string` | none | client secret value, not empty | App registration secret; required |
| `fs.providers[].drive` | `string` | none | Graph drive id | `driveRoot()` builds `/drives/{drive}` from it. Not checked at boot, because a subclass that overrides `driveRoot()` needs none; without it every operation of `fsOneDrive` throws `InvalidArgument` |
| `fs.providers[].simpleUploadLimit` | `integer` (bytes) | `4194304` (4 MiB) | `0` to `250000000` | Largest file stored with one `PUT`; larger files go through an upload session |
| `fs.providers[].uploadFragmentSize` | `integer` (bytes) | `10485760` (10 MiB) | a multiple of `327680` (320 KiB), from `327680` to `62586880` (below 60 MiB) | Bytes per request of an upload session, and the memory one upload holds |
| `fs.providers[].debug` | `boolean` | `false` | `true`, `false` | Passed as `debugLogging` to the Graph client |
| `fs.providers[].provider` | `string` | none | `'fs-temp'` | Not read by `fsOneDrive`; `fsService` creates the named provider first. Optional: `TempFs` is resolved lazily |
| `fs.onedrive.aad_endpoint` | `string` | `'https://login.microsoftonline.com/'` | URL | Authority host of the credential |
| `fs.onedrive.graph_endpoint` | `string` | `'https://graph.microsoft.com/'` | URL | Graph host; requests go to this URL plus `v1.0`, and the token is sent to its host, only over `https`: requests to an `http` URL carry no token. The token scope stays `GRAPH_SCOPE` |

`FS_ONEDRIVE_CONFIGURATION_SCHEMA` checks `fs.onedrive` at boot: an endpoint that is not a URL fails with `InvalidConfiguration`, and an unset one gets the default above.

`download()`, `metadata()`, `zip()`, `unzip()`, `writeStream()`, `append()`, and a `copy()` or `move()` to another provider, stage files in a temp provider named exactly `fs-temp`. The name is hard-coded, but it is resolved on first use, so config order does not matter.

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

The provider requests the `https://graph.microsoft.com/.default` scope unless a subclass redeclares `GRAPH_SCOPE`, so the Graph application permissions granted to the app registration decide which drives it can reach. Reading and a single `PUT` need `Files.ReadWrite.All`. Upload sessions (files above `simpleUploadLimit`, `exclusive` uploads and `append()`) need `Sites.ReadWrite.All`.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `fsOneDrive` | Registered under the `fs` key (`@Injectable('fs')`) at import; `@PerInstanceCheck()`: one instance per `name` | `fsOneDrive` | Other `fs` providers: `fsNative`, `fsTemp` (`@spinajs/fs`), `fsS3`, `fsFTP` | Subclass it, decorate the subclass with `@Injectable('fs')` and `@PerInstanceCheck()`, set `service` to the subclass name. See [Extending the provider](02-extending-the-provider.md) |
| Graph client and credential | Protected fields `Client` and `OneDriveCredentials`, built in `fsOneDrive.resolve()`; not in DI | `Client.initWithMiddleware()` with a `ClientSecretCredential` | none shipped | Override `resolve()`, call `super.resolve()`, then replace `this.Client`. See [Change the Graph cloud or token](02-extending-the-provider.md#change-the-graph-cloud-or-token) |
| `FsMiddleware` | `Array.ofType(FsMiddleware)`, resolved on every top-level action | `ReadOnlyFsGuard` of `@spinajs/fs`, which acts only on a `ReadOnly` provider | `AuthzFsMiddleware` and any registered middleware | Defined in [`@spinajs/fs`](../fs/07-middlewares.md); applies to `fsOneDrive` like to any provider |

Members a subclass can use:

| Member | Type | Meaning |
| --- | --- | --- |
| `Options` | `IOnedriveConfig` | The checked copy of the provider entry from `fs.providers`, including extra keys you add |
| `Client` | `Client` (`@microsoft/microsoft-graph-client`) | Authenticated Graph client, ready after `resolve()` |
| `OneDriveCredentials` | `ClientSecretCredential` | Credential behind `Client` |
| `TempFs` | `fs` | The `fs-temp` provider, for staging downloads and streamed writes |
| `FileInfo` | `FileInfoService` | Reads the metadata of a local file for `metadata()` |
| `getItem(path, select)` | `Promise<IDriveItem \| undefined>` | The drive item at a path, `undefined` when Graph answers 404 |
| `Logger` | `Log` | Logger named `fs-onedrive` |
| `driveRoot()` | `string` | Graph path of the drive, `/drives/{drive}`; throws `InvalidArgument` when `drive` is empty |
| `itemPath(path)` | `string` | Graph path of an item, `/drives/{drive}/root:/{path}:`; encodes each segment, so `#` and `?` stay in the name |
| `fsOneDrive.GRAPH_SCOPE` | `string` | `'https://graph.microsoft.com/.default'`; a subclass redeclares it to request another scope |

## Operations

### Reading

| Method | Behaviour |
| --- | --- |
| `exists` | `true` for a file or a folder, `false` when Graph answers 404 |
| `dirExists`, `isDir` | `true` when the item is a folder |
| `stat` | `IsFile`, `IsDirectory`, `Size`, `CreationTime`, `ModifiedTime`, `Version` (the `cTag`, which changes with the content) and `AdditionalData` (the drive item). `AccessTime` is always `undefined`. A missing item rejects with `IOFail` |
| `list` | Names of the children of a folder, every page of them |
| `hasEntries` | `true` when the folder has at least one child |
| `read`, `readStream` | The content; with an encoding, strings instead of bytes |
| `download` | Streams the content into `fs-temp` and returns the local path. The caller removes the file. A failed download, also one whose temp file cannot be opened, rejects, closes the connection to Graph and leaves no local file |
| `hash` | Hashes the content while it is streamed, without a local copy |
| `metadata` | Downloads the file to `fs-temp`, reads it with `FileInfoService` and removes the copy |
| `zip` | Downloads the sources, files only, to `fs-temp` and archives them there; a plain path keeps its folders as the entry name. The archive lands on `dstFs`, by default `fs-temp` |
| `unzip` | Downloads the archive to `fs-temp` and extracts it onto `dstFs`, by default `fs-temp` |

### Writing

| Method | Behaviour |
| --- | --- |
| `write` | Stores the data, replacing an existing file. Graph creates missing parent folders |
| `upload` | Stores a local file, reading it one fragment at a time. A directory rejects with `IOFail`. With `exclusive: true` an existing file rejects with `ResourceDuplicated` |
| `writeStream` | Returns a stream that is staged in `fs-temp`. On end the staged file is uploaded as by `upload()` and removed. `exclusive` is honoured; `contentType` and `metadata` are ignored |
| `append` | Downloads the file, appends to the local copy and uploads it. A change made by someone else before the upload starts rejects with `IOFail` instead of being overwritten. A missing file is created; when two appends create it at the same time, the second one adds to the file of the first |
| `mkdir` | Creates every missing folder of the path. An existing folder is fine; a file in the way rejects with `IOFail` |

### Copying, moving and removing

| Method | Behaviour |
| --- | --- |
| `copy` | Asks Graph to copy the item and waits until the copy is done, up to 10 minutes. Creates the parent folders and replaces an existing file. A missing source, an item in the way that is not a file (a folder, a OneNote notebook), or the source itself as destination rejects with `IOFail` |
| `move`, `rename` | Changes the parent and the name of the item. Creates the parent folders and replaces an existing file, never a folder or another kind of item. A missing source or such an item in the way rejects with `IOFail` and leaves the destination as it was. A rename that changes only the case of a name works |
| `copy`, `move` to another provider | Files only. Downloads the file to `fs-temp`, uploads it to the other provider and removes the copy; `move` then removes the source, unless it changed meanwhile: then `move` rejects with `IOFail` and both files stay. When the other provider leads to the same item, also through a wrapper or a tenant's dedicated provider of `fsTenant`, or under another case of the name, both reject with `IOFail` before they upload. To find out, they first call `exists()` and `stat()` of the destination on the other provider |
| `rm` | Deletes a file, or a folder with everything in it. A missing item is fine. The drive root (`''`) is refused with `InvalidArgument` |

### Not supported

| Method | Behaviour |
| --- | --- |
| `tmppath` | Throws `MethodNotImplemented`: the drive has no local temp paths. Use the `fs-temp` provider |
| `resolvePath` | Throws `MethodNotImplemented`: the drive has no local paths. A `fs-path://` config value for this provider stays `null` |
| `signedUrl`, `getSignedUrl` | Reject with `MethodNotImplemented` |
| `unzip` onto a OneDrive provider | Rejects with `MethodNotImplemented`, because it needs a local destination path |

`zip()` onto a OneDrive provider works, but the `asFilePath()`, `asStream()` and `asBase64()` of its result expect a local file. Read the archive with `zip.fs.readStream()`.

### How upload works

- A file up to `simpleUploadLimit` goes in one `PUT` of the content.
- A larger file goes through an upload session: one request creates the session, then the file is sent in fragments of `uploadFragmentSize` to the URL Graph returns. That URL is pre-authenticated, so the fragments carry no token.
- `exclusive: true` always uses a session with the conflict behaviour `fail`, also for a small file, because only there does Graph refuse an existing file atomically. An empty file cannot go through a session: with `exclusive` it is a check followed by a `PUT`.
- When the last answer of an `exclusive` upload gets lost, the upload is accepted if the stored item holds the same bytes, also when someone else stored them at that moment. A file used as a lock therefore needs a unique value in it, such as a UUID.
- A fragment answered with 429, 500, 502, 503 or 504, or cut by a dropped connection, is sent again up to 3 times, after the `Retry-After` of the answer or after 1, 2 and 4 seconds. Any other failure cancels the session and rejects.
- When only the answer to a fragment got lost, the upload asks Graph which bytes it has and goes on from there. When that fragment was the last one, it compares the stored item with the bytes it sent before it reports success or failure.
- The single `PUT` of a small file is not repeated: a 429, a 503 or a dropped connection rejects with `IOFail`, and the caller decides whether to write again.

```mermaid
sequenceDiagram
  participant O as fsOneDrive
  participant G as Microsoft Graph
  participant U as Upload URL
  O->>G: POST createUploadSession (token, conflictBehavior)
  G-->>O: uploadUrl
  loop every fragment
    O->>U: PUT bytes a-b/total (no token)
    U-->>O: 202 Accepted, 201 Created for the last one
  end
  opt a fragment fails
    O->>U: DELETE
  end
```

## Important behaviour

- `writeStream()` emits `'close'` once the file is stored and `'error'` when the write failed, also after `'finish'`. Wait for `'close'` or `'error'`. A stream you end with `destroy()` without an error stores nothing and emits neither of them. With a source, `writeStream(path, source)` emits `'error'` and stores nothing when the source fails or closes before its end; a source error that is not an `Error` becomes an `IOFail`.
- `append()` is guarded only until its upload session is created. A change made while the bytes are sent is overwritten, so of several appends that run at the same time some can be lost although all of them resolve. Let one process append at a time when every line counts.
- `move()` onto an existing file is not atomic. The file in the way is renamed aside first, then the source is moved, then the old file is deleted; for a moment the destination does not exist. A request whose answer was lost is sent again up to 3 times.
- When the file in the way is changed, renamed or moved before it is renamed aside, `move()` rejects with `IOFail` and changes nothing. When another app moves it away later, for example into an archive folder, it stays there and is not deleted.
- When the source is changed, renamed or moved by someone else before Graph carries out the `move()`, it rejects with `IOFail`. So of two `move()` calls that take one source to different places at the same time, only one resolves. With the same target path both can resolve, so give each worker its own folder when a move claims a job.
- When a `move()` fails, the provider reads both files again. If the source is already at its new place, the move counts as done. Otherwise the old file gets its name back, unless another file took that name.
- After a longer outage of Graph in the middle of a `move()`, two results are possible that the provider cannot repair. The old file may stay in the same folder under a `<uuid><ext>` name; an error with that name is logged. And a move that Graph carried out may be reported as failed, so check the destination before you repeat it. A process killed in the middle also leaves the old file under the `<uuid><ext>` name, without a log entry.
- Two `move()` calls that run at the same time to one free name rely on Graph to refuse the second, because the name is taken. Microsoft's pages do not document what Graph does there. To create a lock file, use an `exclusive` upload.
- `list()` returns the names of the children, not full paths, like `fsNative`.
- A missing item makes `exists()`, `dirExists()`, `isDir()` and `hasEntries()` return `false`. Every other failed Graph call rejects with `IOFail`.
- The temp provider name `fs-temp` is hard-coded and resolved lazily on first `TempFs` access; a missing provider throws `ResolveException` then, not at boot.
- The `Config` field (`@Config('fs.onedrive')`) holds the `{ aad_endpoint, graph_endpoint }` object (`IOnedriveEndpoints`), not provider options. Provider options come from `Options`.
- `debug: true` makes the Graph client print the URL of every request, file names included, to `console`, past the logger. Keep it off in production.
- The auth provider calls `ClientSecretCredential.getToken()` on each Graph request and sends an empty token when the call returns `null`.

## Best practices

- When your own code creates the provider, call `DI.resolve(fsOneDrive, [checkOptions(fsOneDrive, options)])` with `checkOptions` from `@spinajs/configuration`: the class itself has no defaults.
- Keep `clientSecret` out of config files: read it from `process.env` in the config entry.
- Declare an `fs-temp` provider with room for the largest file: `writeStream()`, `append()`, `download()`, `metadata()`, `zip()` and `unzip()` use it.
- Give each drive its own entry and `name`; `@PerInstanceCheck()` keeps one Graph client per name.


## Examples

### Inject the OneDrive provider into a report service

```ts sample
import '@spinajs/fs-onedrive';
import { fs, FileSystem } from '@spinajs/fs';

export class QuarterlyReportPublisher {
  @FileSystem('sharepoint-documents')
  protected Documents: fs;

  public async publish(quarter: string, csv: string): Promise<void> {
    await this.Documents.write(`reports/${quarter}.csv`, csv, 'utf-8');
  }
}
```

## Related

- [`@spinajs/fs`](../fs/README.md): provider contract, `fsService`, `getFs()`, `@FileSystem()`, temp provider and middlewares.
- [Extending the provider](02-extending-the-provider.md): change how an operation works and swap the Graph client.
- [Upload large files and stream them back](recipes/02-large-files.md): upload sessions, streamed writes and reads.
