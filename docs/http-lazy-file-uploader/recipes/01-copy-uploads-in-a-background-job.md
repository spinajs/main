# Copy form uploads to S3 in a background job

A copy to S3 or FTP can take longer than the client should wait. Put `HttpLazyFileUploader` on the upload route: the request checks the file, queues a `LazyUploadJob` and answers at once, and a worker copies the file to the bucket later.

## When to use

- Users send files in a plain `multipart/form-data` form and the target storage is slow or remote.
- The answer must not depend on how fast S3 or the FTP server is today.
- Checks by content (type, size) must still fail the request, before anything is queued.

Pick the upload path by what the client sends and what the action needs:

| You need | Use |
| --- | --- |
| The file in its final storage when the action runs | `@File({ fs })` of `@spinajs/http`: a synchronous copy. See [Accept and store file uploads](../../http/recipes/04-accept-file-uploads.md). |
| A plain form upload, answered before the slow copy | `HttpLazyFileUploader`, this recipe. |
| Large files, resume after a dropped connection, quotas, per-user sessions | `@spinajs/upload`. See [Accept large files with resumable uploads](../../upload/recipes/01-resumable-uploads.md). |

## What you need

- Packages: `@spinajs/http`, `@spinajs/http-lazy-file-uploader`, `@spinajs/fs`, `@spinajs/fs-s3`, `@spinajs/queue` with a transport such as `@spinajs/queue-stomp-transport`, and `@spinajs/orm` with a driver for the `queue_jobs` table.
- The upload directory provider `__file_upload_default_provider__`; `@spinajs/http` ships it as `fsNative` in `os.tmpdir()`. It is the source of every copy.
- A worker process on the **same host** as the web process: it reads the file from that temporary directory.
- Job tracking set up as in [Run a background job](../../queue/recipes/01-run-a-background-job.md#what-you-need).

## Steps

1. Configure the target bucket, the queue connection and the job's route. Give web process and worker the same file: the job carries provider names, not paths.

```ts sample
const config = {
  db: { Aliases: { queue: 'main' } },
  fs: {
    // fsService refuses to start without it
    defaultProvider: 'media-s3',
    s3: {
      // no credentials: the AWS default provider chain (instance role, AWS_PROFILE) supplies them
      config: { region: 'eu-central-1' },
    },
    providers: [{ service: 'fsS3', name: 'media-s3', bucket: 'acme-media', createBucketIfNotExists: false }],
  },
  queue: {
    default: 'broker',
    connections: [
      {
        service: 'StompQueueClient',
        name: 'broker',
        host: 'ws://localhost:61614/ws',
        defaultQueueChannel: '/queue/jobs',
        defaultTopicChannel: '/topic/events',
      },
    ],
    routing: {
      LazyUploadJob: {
        channel: '/queue/lazy-file-upload',
        // without it the first failed copy is final
        maxRetries: 3,
        backoff: { kind: 'exponential', delayMs: 5000, maxDelayMs: 60_000 },
        deadLetterChannel: '/queue/lazy-file-upload.dlq',
      },
    },
  },
};

export default config;
```

2. Declare the route. Leave `fs` out of the options: the source stays the temporary directory and nothing is copied during the request. `options.fs` of the uploader names the target.

```ts sample
import { getFs } from '@spinajs/fs';
import { BaseController, BasePath, File, FileTypeEnum, FileValidationMiddleware, Get, IUploadedFile, Ok, Param, Post } from '@spinajs/http';
import { HttpLazyFileUploader } from '@spinajs/http-lazy-file-uploader';

@BasePath('media')
export class MediaController extends BaseController {
  /** POST /media  multipart: "video" = one MP4 or MOV up to 2 GB */
  @Post()
  public async upload(
    @File({
      required: true,
      maxFileSize: 2 * 1024 * 1024 * 1024,
      fileInfo: true,
      middlewares: [{ service: FileValidationMiddleware, options: { types: [FileTypeEnum.mp4, FileTypeEnum.mov] } }],
      uploader: { service: HttpLazyFileUploader, options: { fs: 'media-s3' } },
    })
    video: IUploadedFile,
  ) {
    // BaseName is the key in the bucket once the job ran; Name is the client's file name
    return new Ok({ key: video.BaseName, name: video.Name, bytes: video.Size, type: video.Info?.MimeType });
  }

  /** GET /media/<key from the upload answer> */
  @Get(':key')
  public async status(@Param() key: string) {
    const stored = await getFs('media-s3').exists(key);
    return new Ok({ key, stored });
  }
}
```

3. Start the worker. It must resolve `fsService` itself, so `getFs()` finds both providers, and import the packages that register the provider, the transport and the ORM driver: `consume()` of a job resolves the `Orm`.

```ts sample
import '@spinajs/fs-s3';
import '@spinajs/orm-mysql'; // the driver of your "main" connection
import '@spinajs/queue-stomp-transport';
import { DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { LazyUploadJob } from '@spinajs/http-lazy-file-uploader';
import { Orm } from '@spinajs/orm';
import { QueueService } from '@spinajs/queue';

export async function startLazyUploadWorker() {
  await DI.resolve(fsService);
  // before the queue service, so that the database closes after the last jobs
  await DI.resolve(Orm);
  const queue = await DI.resolve(QueueService);
  await queue.consume(LazyUploadJob);

  process.once('SIGTERM', () => void queue.stopConsuming(LazyUploadJob));
}
```

4. Try it:

```sh
curl -F video=@talk.mp4 localhost:3000/media
# 200 {"key":"3f0c...","name":"talk.mp4","bytes":734003200,"type":"video/mp4"}
curl localhost:3000/media/3f0c...
# 200 {"key":"3f0c...","stored":false}   until the worker copied it, then true
curl -F video=@setup.exe localhost:3000/media
# 400: the content is not one of the allowed types, nothing is queued
```

## How it works

1. formidable writes the file to `__file_upload_default_provider__`. The upload middlewares run on that temporary file, so `FileValidationMiddleware` can still answer 400.
2. `HttpLazyFileUploader.upload()` calls `LazyUploadJob.emit()` with the source provider name, the target `options.fs`, the path `BaseName` and `DeleteAfterUpload: true`.
3. The action gets the file with `Provider: null`: it is not in the bucket yet.
4. The worker's `LazyUploadJob.execute()` runs `copy(BaseName, BaseName, target)` on the source provider. `fsNative` hands the local file to `fsS3.upload()`. Then it removes the temporary file and returns `'finished'`.
5. A failed copy is retried with the route's `backoff` up to `maxRetries` times, then the job is `dead` in `queue_jobs` and goes to the dead-letter channel.

The full flow with a sequence diagram: [Lazy file upload](../01-lazy-file-upload.md#how-it-works) and [Upload job and worker](../02-upload-job-and-worker.md#how-it-works).

## Variations

- **One target per route.** The uploader is `@NewInstance()`, so each route keeps its own options: `{ fs: 'invoices-s3' }` on one route and `{ fs: 'avatars-s3' }` on another.
- **Keep the source for a scanner.** `options: { fs: 'media-s3', deleteAfterUpload: false }` leaves the file in the source provider after the copy. Remove it yourself, or the temporary directory fills up.
- **Several files.** `@Files({ uploader: ... }) videos: IUploadedFile[]` queues one job per file.
- **A worker on another host.** Set the route's `fs` to a provider both hosts reach, such as a shared mount. The request then copies the file there first, synchronously, and the job copies it on from that provider.
- **The job id in the answer.** `HttpLazyFileUploader` drops it; see [Track each background copy by its job id](02-track-each-copy-by-job-id.md).

## Pitfalls

- **The bare class has no options.** `@File({ uploader: HttpLazyFileUploader })` passes `{}`, the request succeeds and every job fails with `IOFail`. Always use `{ service, options: { fs } }`.
- **`stored: false` is not an error.** A missing key means the job is queued, running or failed; read the job row to tell them apart ([recipe 2](02-track-each-copy-by-job-id.md)).
- **`spinajs fs-lazy:process` alone is not enough here.** The bin does not import `@spinajs/fs-s3`, the queue transport or the ORM driver. List a module that imports them in [`system.cli.imports`](../../cli/01-running-the-cli.md#configuration), or run the worker of step 3.
- **A dead copy keeps its source.** The temporary file is removed only after a successful copy. With `os.tmpdir()` as the source, a reboot or a tmp cleaner can still delete it before you copy it again.
- **One delivery at a time per worker.** The consumer resolves `LazyUploadJob` as a DI singleton and fills it per message; concurrent deliveries in one process share that instance.

## See also

- [Lazy file upload](../01-lazy-file-upload.md)
- [Upload job and worker](../02-upload-job-and-worker.md)
- [Accept and store file uploads](../../http/recipes/04-accept-file-uploads.md)
- [Retry failed jobs and dead-letter the rest](../../queue/recipes/03-retry-and-dead-letter.md)
- [S3 file provider](../../fs-s3/01-s3-file-provider.md)
