# Track each background copy by its job id

`HttpLazyFileUploader` queues the copy but drops the `JobId` that `LazyUploadJob.emit()` returns, so the client cannot tell a queued copy from a failed one. A subclass that emits the job itself puts the id into the uploaded file's `Data`, and a status route reads the job's row in `queue_jobs`.

## When to use

- The client shows "processing" after an upload and must learn when the file is in place, or that the copy gave up.
- Support needs to find the job row, its attempts and its last error, for one upload.

## What you need

- Everything from [Copy form uploads to S3 in a background job](01-copy-uploads-in-a-background-job.md): the config, the route and the worker. The worker stays unchanged: it still consumes `LazyUploadJob`.
- Job tracking (`queue_jobs` and the `queue` ORM connection), as in [Run a background job](../../queue/recipes/01-run-a-background-job.md#what-you-need).

## Steps

1. Subclass the uploader. Emit the same `LazyUploadJob` as `HttpLazyFileUploader.upload()` does, and return the id in `Data`.
2. Use the subclass on the route and hand the id to the client.
3. Add a route that reads the job row by that id. No row yet means no worker has picked the job up.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { BaseController, BasePath, File, Get, IUploadedFile, Ok, Param, Post } from '@spinajs/http';
import { HttpLazyFileUploader, LazyUploadJob } from '@spinajs/http-lazy-file-uploader';
import { JobModel } from '@spinajs/queue';

type WithCopyJob = { copyJobId?: string };

@Injectable()
@NewInstance()
export class TrackedLazyUploader extends HttpLazyFileUploader {
  public async upload(file: IUploadedFile): Promise<IUploadedFile<WithCopyJob>> {
    if (!file.Provider) {
      throw new Error(`No source filesystem for ${file.BaseName}`);
    }

    const copyJobId = await LazyUploadJob.emit({
      ToFilesystem: this.Options.fs,
      Path: file.BaseName,
      SourceFilesystem: file.Provider.Name,
      DeleteAfterUpload: this.Options.deleteAfterUpload ?? true,
    });

    return { ...file, Provider: null, Data: { copyJobId } };
  }
}

@BasePath('media')
export class MediaController extends BaseController {
  @Post()
  public async upload(
    @File({
      required: true,
      maxFileSize: 2 * 1024 * 1024 * 1024,
      uploader: { service: TrackedLazyUploader, options: { fs: 'media-s3' } },
    })
    video: IUploadedFile<WithCopyJob>,
  ) {
    return new Ok({ key: video.BaseName, name: video.Name, copyJobId: video.Data?.copyJobId });
  }

  /** GET /media/copies/<copyJobId from the upload answer> */
  @Get('copies/:jobId')
  public async copyStatus(@Param() jobId: string) {
    const job = await JobModel.query().byJobId(jobId).first();
    if (!job) {
      return new Ok({ status: 'queued' });
    }

    return new Ok({
      status: job.Status,
      attempt: `${job.Attempt}/${job.MaxAttempts}`,
      error: job.Status === 'dead' ? job.LastError : undefined,
    });
  }
}
```

4. Poll the status until it is `success` or `dead`:

```sh
curl -F video=@talk.mp4 localhost:3000/media
# 200 {"key":"3f0c...","name":"talk.mp4","copyJobId":"9b2e..."}
curl localhost:3000/media/copies/9b2e...
# 200 {"status":"queued"}, then "executing", then {"status":"success","attempt":"0/4"}
```

## How it works

1. `QueueJob.emit()` gives the job a UUID `JobId`, sends it and returns the id. It does not touch the database.
2. `FromFile.extract()` hands the action whatever `upload()` returns, so `Data.copyJobId` reaches the controller.
3. The worker's consumer inserts the `queue_jobs` row when it first receives the job, then moves it through `executing` to `success`, or to `retrying` and `dead` on failures. `MaxAttempts` is the route's `maxRetries` plus one.
4. `JobModel.query().byJobId()` is a query scope of `@spinajs/queue`; the row also has `Progress`, `ExecutedAt` and `FinishedAt`.

Row columns and statuses: [Job tracking](../../queue/03-job-tracking.md). Extension points of the uploader: [Custom uploaders and jobs](../03-custom-uploaders-and-jobs.md).

## Variations

- **Every route at once.** `DI.register(TrackedLazyUploader).as(HttpLazyFileUploader)` at startup, before the first upload request, gives the subclass to every route that names `HttpLazyFileUploader`.
- **Retries per upload.** Add `RetryCount: 5` to the values passed to `emit()`. It wins over `queue.routing.LazyUploadJob.maxRetries`.
- **An authorized status route.** [`@spinajs/queue-http-progress`](../../queue-http-progress/README.md) mounts `GET jobs/v1/:jobId/status` and checks `job:read` on the row; `@spinajs/authz-queue/jobs` grants it to the `user` role on the jobs that user emitted. The job is emitted inside the upload request, so the uploading user is its initiator.
- **Your own job.** For richer progress (`phase`, `message`) or extra fields, emit your own `QueueJob` instead; see [Write your own uploader and job](../03-custom-uploaders-and-jobs.md#write-your-own-uploader-and-job).

## Pitfalls

- **The status route above reads any job.** A job id is hard to guess, but it is not a permission. Check that the job belongs to the caller, or use `@spinajs/queue-http-progress`.
- **Progress is `0` or `100`.** `LazyUploadJob` reports only the start and the end of the copy; show a spinner, not a bar.
- **Do not redeclare `Log` in the subclass.** `HttpLazyFileUploader` defines it with `@Logger('http')` as a non-configurable getter on its prototype.
- **Keep `@NewInstance()` on the subclass.** Without it the first route's options would serve every route.
- **`DeleteAfterUpload` must stay in the values.** Leave it out and the job keeps the temporary file after the copy.

## See also

- [Copy form uploads to S3 in a background job](01-copy-uploads-in-a-background-job.md)
- [Custom uploaders and jobs](../03-custom-uploaders-and-jobs.md)
- [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md)
- [Job status route](../../queue-http-progress/01-job-status-route.md)
