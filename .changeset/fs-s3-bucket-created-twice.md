---
"@spinajs/fs-s3": patch
---

Two instances that start at the same time and both create the missing bucket now both start. Before, S3 refused the second `CreateBucket` with `BucketAlreadyOwnedByYou` or `OperationAborted`, and that instance stopped. It now waits until the bucket is there, for up to 60 seconds. A bucket name that belongs to another account still stops the start.
