# http-lazy-file-uploader recipes

Task-first guides to `@spinajs/http-lazy-file-uploader`: answering a form upload at once and copying the file to slow storage in a queue job.

| Recipe | Use it when |
| --- | --- |
| [Copy form uploads to S3 in a background job](01-copy-uploads-in-a-background-job.md) | A plain form upload must not wait for the copy to S3 or FTP |
| [Track each background copy by its job id](02-track-each-copy-by-job-id.md) | The client must learn when the copy finished or gave up |

For resumable uploads of large files use [`@spinajs/upload`](../../upload/recipes/README.md); for a synchronous copy during the request use [`@spinajs/http`](../../http/recipes/04-accept-file-uploads.md).
