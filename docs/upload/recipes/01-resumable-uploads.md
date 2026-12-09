# Accept large files with resumable uploads

A single `multipart/form-data` request fails as a whole when the connection drops at 90%. With `@spinajs/upload` the client sends the file as numbered parts, each with its SHA-256, and after a failure asks the server which parts it still needs. You get a verified file on your storage, scoped to the user who uploaded it.

## When to use

- Files are large (videos, scans, backups, data exports) or clients sit on unreliable networks.
- A user must be able to continue an upload after a crash, a reload or a lost connection.
- You need proof that the stored file is byte for byte what the client hashed.

## What you need

- Packages: `@spinajs/upload`, `@spinajs/http`, `@spinajs/validation`, `@spinajs/fs`, `@spinajs/orm` with a driver, `@spinajs/orm-cli` (for `migrate-up`)
- Two `fs` providers: one for the parts, one for the merged files. See [Storage providers](../07-storage-providers.md).
- A database connection for the three upload tables. See [Database](../12-database.md).

## Steps

1. Define the providers and the connection in your app's config. `upload.fs.temp` and `upload.fs.files` default to the provider names `upload-temp` and `upload-files`; the package ships neither, so define both.

```ts
// config/upload.ts in your app
export default {
  fs: {
    defaultProvider: 'upload-files',
    providers: [
      { service: 'fsNative', name: 'upload-temp', basePath: './data/upload-parts' },
      { service: 'fsNative', name: 'upload-files', basePath: './data/files' },
    ],
  },
  db: {
    // the upload tables go to the connection that db.Aliases.upload names: 'default' unless you change it
    Connections: [{ Driver: 'orm-driver-sqlite', Filename: './data/app.sqlite', Name: 'main' }],
    DefaultConnection: 'main',
  },
};
```

2. Create the tables. Importing `@spinajs/upload` registers its migration; the app refuses to boot until it is applied.

```sh
npx spinajs migrate-up
```

3. Subclass `UploadController` in a directory listed in `system.dirs.controllers`. Give it a `@BasePath`, an `ownerOf()` that names the signed-in user, and an `authorize()` that checks every action.

```ts sample
import { AuthenticationFailed, ResourceNotFound } from '@spinajs/exceptions';
import { BasePath } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import type { UploadSession } from '@spinajs/upload';
import { UploadController } from '@spinajs/upload/http';
import type { UploadAction } from '@spinajs/upload/http';

/** Your authentication layer: the signed-in user's id, if any. */
declare function signedInUserId(req: Request): string | undefined;

// POST /videos/uploads, PUT /videos/uploads/:upload/parts/:part, POST /videos/uploads/:upload/complete, ...
@BasePath('videos/uploads')
export class VideoUploadsController extends UploadController {
  protected async ownerOf(req: Request): Promise<string | null> {
    const user = signedInUserId(req);
    // never return null for an anonymous request: null turns owner scoping off
    if (user === undefined) throw new AuthenticationFailed('sign in to upload videos');
    return user;
  }

  protected async authorize(_action: UploadAction, req: Request, session?: UploadSession): Promise<void> {
    const user = await this.ownerOf(req);
    if (session && session.owner !== user) throw new ResourceNotFound('no such upload');
  }
}
```

4. On the client, create the session, keep its id, and send the parts the server says are missing. The same function resumes an upload after a crash: call it again with the stored id.

```ts sample
import { createHash } from 'node:crypto';

interface UploadState {
  id: string;
  status: string;
  partSize: number;
  missingParts: number[];
}

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest();

/** Creates the session and returns its id; store it (a file, localStorage) to resume later. */
export async function startUpload(base: string, name: string, file: Buffer, headers: Record<string, string>): Promise<string> {
  const res = await fetch(base, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ name, size: file.length, sha256: sha256(file).toString('hex') }),
  });
  if (res.status !== 201) throw new Error(`create failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as UploadState).id;
}

/** Sends every missing part, then completes. Safe to call again after any failure. */
export async function finishUpload(base: string, id: string, file: Buffer, headers: Record<string, string>): Promise<UploadState> {
  const state = (await (await fetch(`${base}/${id}`, { headers })).json()) as UploadState;
  if (state.status !== 'open') return state;

  for (const part of state.missingParts) {
    // a copy: fetch takes a Uint8Array over its own ArrayBuffer, and sets Content-Length for it
    const bytes = new Uint8Array(file.subarray((part - 1) * state.partSize, part * state.partSize));
    const res = await fetch(`${base}/${id}/parts/${part}`, {
      method: 'PUT',
      headers: { ...headers, 'content-type': 'application/octet-stream', 'content-digest': `sha-256=:${sha256(bytes).toString('base64')}:` },
      body: bytes,
    });
    if (!res.ok) throw new Error(`part ${part} failed: ${res.status} ${await res.text()}`);
  }

  const completed = await fetch(`${base}/${id}/complete`, { method: 'POST', headers });
  if (completed.status !== 200) throw new Error(`complete failed: ${completed.status} ${await completed.text()}`);
  return (await completed.json()) as UploadState;
}
```

5. Run the [sweeper](05-clean-up-abandoned-uploads.md) on a schedule, so sessions nobody finishes are expired and their parts removed.

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant U as VideoUploadsController
  participant S as UploadService
  C->>U: POST /videos/uploads
  U->>S: create(), with ownerOf() as owner
  S-->>C: 201 id, partSize, missingParts
  C->>U: PUT parts/1..n, each with Content-Digest
  Note over C,U: the connection drops
  C->>U: GET /videos/uploads/:id
  U-->>C: missingParts lists what is not stored
  C->>U: PUT the missing parts
  C->>U: POST /videos/uploads/:id/complete
  U->>S: complete() re-hashes every part and the file
  S-->>C: 200 status completed, sha256, mime
```

- `create` fixes the part size and count, the declared MIME type (from the file name) and `expiresAt`. Defaults come from `upload.limits`; see [Configuration](../02-configuration.md).
- Every part is checked for its exact `Content-Length` and its SHA-256 before it is committed. A part sent again replaces the stored copy.
- `complete` reads every stored part back, hashes it and the whole file, and writes the merged file to the files provider. A part that changed in storage is dropped and shows up in `missingParts` again, so `finishUpload` repairs it on its next call.
- Every `:upload` route loads the session with the owner from `ownerOf()`: another user's session answers `404`, like a missing one.

The full route and error list is on [Wire protocol](../01-protocol.md).

## Variations

- **Resume a sequential upload by offset.** `HEAD {base}/:upload` answers `Upload-Offset`, `Upload-Length` and `Upload-Part-Size` with no body; continue at part `offset / partSize + 1`.
- **Send parts in parallel.** Parts are independent and may arrive in any order. Run several `PUT`s at once from `missingParts`.
- **Let the client pick the part size.** Send `partSize` in the create body; it must lie within `upload.limits.minPartSize`..`maxPartSize`.
- **Cancel an upload.** `DELETE {base}/:upload` aborts an open session, removes its parts and runs `onAborted()`.
- **Nest uploads under a resource.** `@BasePath('projects/:project/uploads')` gives `req.params.project` to every route; see [Extending the controller](../04-extending-the-controller.md).
- **Show a user's unfinished uploads after a reload.** `UploadSession.query().ofOwner(userId).open()` lists them; see [Database](../12-database.md#list-a-users-unfinished-uploads).
- **Upload without HTTP.** `UploadService` runs the same operations from a socket handler or a job; see [Service and hooks](../05-service-and-hooks.md).

## Pitfalls

- **`ownerOf()` returning `null`** turns owner scoping and the open-session cap off: any caller can complete any session whose id it guesses. Throw when there is no principal.
- **Browser clients need CORS and CSRF settings.** Expose `Location`, `Upload-Offset`, `Upload-Length` and `Upload-Part-Size` in `http.cors.exposedHeaders`, allow `content-digest` when you set `http.cors.allowedHeaders`, and list the SPA origin in `http.csrf.allowedOrigins`. See [CORS](../../http/16-cors.md) and [CSRF guard](../../http/23-csrf-guard.md).
- **Parts must be sent with an exact `Content-Length`** and as `application/octet-stream`. A chunked body answers `411`; a JSON content type is taken by a body parser and answers `415`.
- **A file hash is required by default.** Send `sha256` at create or at complete, or set `upload.integrity.fileDigest` to `'optional'`. In a browser, hash the file with an incremental SHA-256 library while reading the parts.
- **Parts must arrive within the request timeout.** Node ends a request after `server.requestTimeout` (300 s by default); pick a part size the slowest client sends well within it. See [Limits](../06-limits.md#node-request-timeout).

## See also

- [Wire protocol](../01-protocol.md)
- [Integrity](../03-integrity.md)
- [Extending the controller](../04-extending-the-controller.md)
- [Restrict file types, sizes and quotas](02-restrict-types-sizes-and-quotas.md)
- [Attach and process a file once its upload completes](03-act-on-completed-uploads.md)
