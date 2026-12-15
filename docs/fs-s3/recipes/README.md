# fs-s3 recipes

Task-first guides to `@spinajs/fs-s3`: connecting a bucket and a local S3 store, streaming large objects with checksums, and private download links. Everything that works on any provider is in the [fs recipes](../../fs/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Connect a bucket, with a local S3 store for development](01-bucket-and-local-s3.md) | Production uses S3, and development and tests should run against LocalStack or MinIO with the same code |
| [Stream large files into and out of a bucket](02-stream-large-files.md) | Recordings, dumps or exports are too large for memory and need a checksum next to them |
| [Serve private files through S3 presigned or CloudFront links](03-private-download-links.md) | Browsers download from a private bucket or a CloudFront distribution until a set time, under a readable file name |
