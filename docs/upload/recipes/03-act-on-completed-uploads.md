# Attach and process a file once its upload completes

When an upload completes, the file is verified and stored, but your app does not know about it yet. Attach it to your own record in `onCompleted()`, inside the complete request, and leave slow work such as text extraction or virus scanning to a worker that consumes the `UploadCompleted` event.

## When to use

- A verified file must become a document, an attachment or an avatar before the client gets its answer.
- Heavy processing (thumbnails, OCR, scanning, indexing) must not hold the complete request.
- Other services want to know about finished, failed or abandoned uploads.

## What you need

- Packages: `@spinajs/upload`, `@spinajs/http`, `@spinajs/fs`, `@spinajs/queue` and a queue transport
- A working upload controller; see [Accept large files with resumable uploads](01-resumable-uploads.md).
- A queue connection for the events you consume. See [Connections and routing](../../queue/02-connections-and-routing.md).

## Steps

1. Route the events you consume to a real queue connection. The package routes all twelve upload events to a black hole by default.

```ts
// config/queue.ts in your app; 'events' is a connection in queue.connections
export default {
  queue: {
    routing: {
      UploadCompleted: { connection: 'events', channel: '/topic/uploads' },
    },
  },
};
```

2. Override `onCompleted()` to attach the file, and start a consumer for the heavy work. Both must be idempotent, keyed by the upload id.

```ts sample
import { DI } from '@spinajs/di';
import { AuthenticationFailed, ResourceNotFound } from '@spinajs/exceptions';
import { getFs } from '@spinajs/fs';
import { BasePath } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { QueueService } from '@spinajs/queue';
import { UploadCompleted } from '@spinajs/upload';
import type { UploadSession } from '@spinajs/upload';
import { UploadController } from '@spinajs/upload/http';
import type { UploadAction } from '@spinajs/upload/http';

/** Your authentication layer. */
declare function signedInUserId(req: Request): string | undefined;

/** Your document store. Both writes are upserts keyed by the upload id. */
declare const documents: {
  attach(doc: { uploadId: string; ownerId: string; name: string; filesFs: string; fileKey: string; sha256: string; mime: string | null }): Promise<void>;
  isIndexed(uploadId: string): Promise<boolean>;
  saveText(uploadId: string, text: string): Promise<void>;
};

/** Your text extractor. */
declare function extractText(file: NodeJS.ReadableStream, mime: string): Promise<string>;

@BasePath('documents/uploads')
export class DocumentUploadsController extends UploadController {
  protected async ownerOf(req: Request): Promise<string | null> {
    const user = signedInUserId(req);
    if (user === undefined) throw new AuthenticationFailed('sign in to upload');
    return user;
  }

  protected async authorize(_action: UploadAction, req: Request, session?: UploadSession): Promise<void> {
    if (session && session.owner !== (await this.ownerOf(req))) throw new ResourceNotFound('no such upload');
  }

  // Runs until it succeeds: a rejection fails this complete, and the client's next complete runs it again.
  protected async onCompleted(session: UploadSession, _req: Request): Promise<unknown> {
    await documents.attach({
      uploadId: session.id,
      ownerId: session.owner!,
      name: session.name,
      filesFs: session.files_fs,
      fileKey: session.file_key!,
      sha256: session.sha256!,
      mime: session.detected_mime,
    });
    return undefined;
  }
}

/** Runs in a worker process. */
export async function startTextIndexer(): Promise<void> {
  const queue = await DI.resolve(QueueService);
  await queue.consume<UploadCompleted>(UploadCompleted, async (event) => {
    // final events are delivered at least once
    if (await documents.isIndexed(event.UploadId)) return;
    const file = await getFs(event.FilesFs).readStream(event.FileKey);
    await documents.saveText(event.UploadId, await extractText(file, event.Mime));
  });
}
```

## How it works

```mermaid
sequenceDiagram
  participant C as Client
  participant U as DocumentUploadsController
  participant S as UploadService
  participant H as upload.complete hooks
  participant Q as Queue
  participant W as Worker
  C->>U: POST /documents/uploads/:id/complete
  U->>S: complete(session, input, onCompleted)
  S->>S: assemble, verify, commit status completed
  S->>Q: emit UploadCompleted after the commit
  S->>H: run before hooks
  S->>U: onCompleted(session, req)
  S->>H: run after hooks
  S->>S: set handled_at
  S-->>C: 200 status completed
  Q->>W: UploadCompleted
  W->>W: read the file, extract, index
```

- `onCompleted()` and the `upload.complete` hook run once per session while `handled_at` is null. A rejection leaves it null; the complete answers `500` `upload.internal` (or the error's own status, such as `403` for `Forbidden`), and the next complete runs them again.
- `UploadCompleted` is emitted after the commit, so a consumer never sees a session that was rolled back. If the emit fails, the [sweeper](05-clean-up-abandoned-uploads.md) emits it again after `upload.assembly.staleAfter`.
- The event carries `UploadId`, `Owner`, `FileName`, `Metadata`, `FilesFs`, `FileKey`, `Sha256` and `Mime`, so the worker needs no database read to find the file. See [Events](../09-events.md).

## Variations

- **A rule for every caller.** An `ActionHook<'upload.complete'>` runs around `onCompleted()` for every controller and for direct `UploadService.complete()` calls. Its input has `upload` (the completed view), `owner`, `metadata`, `filesFs` and `fileKey`. See [Service and hooks](../05-service-and-hooks.md#hook-actions).
- **React to the other endings.** `UploadFailed`, `UploadAborted` and `UploadExpired` are final events too, delivered at least once. Route them like `UploadCompleted`.
- **Clean up your own records on cancel.** Override `onAborted(session, req)`. It runs once, for the `DELETE` that aborted the session; a failure is logged and the `DELETE` still answers `204`.
- **Store your ids with the session.** Return them from `metadataFor(req, dto)`, for example `{ folderId }` from the path; they arrive in `session.metadata` and in every event's `Metadata`.

## Pitfalls

- **`onCompleted()` can run twice.** A crash between your work and the `handled_at` update runs it again on the next complete. Make it an upsert keyed by `session.id`.
- **Events can come twice too.** Dedupe on `UploadId` in every consumer.
- **The event can arrive before `onCompleted()` finished.** `UploadCompleted` is emitted at the commit, before the handlers run, so a consumer must not expect your record to exist yet.
- **Keep `onCompleted()` short.** The client waits for it. Anything slow belongs in the consumer.
- **An `after` hook error is only logged.** Work that must be retried belongs in a `before` hook or in `onCompleted()`.
- **Never wrap `complete()` in your own transaction.** The service commits on its own and emits events after its commit; inside your transaction they go out before the data is committed.
- **No secrets in session metadata.** It travels in every event.
- **`UploadPartStored` is chatty.** One per part; leave it on the black hole unless you need progress.

## See also

- [Events](../09-events.md)
- [Service and hooks](../05-service-and-hooks.md)
- [Extending the controller](../04-extending-the-controller.md)
- [Events and jobs](../../queue/01-events-and-jobs.md)
