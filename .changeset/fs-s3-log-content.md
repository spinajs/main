---
"@spinajs/fs-s3": patch
---

The log entry of an AWS request no longer holds the content of the file that is written or read. It keeps the command and the rest of its input, and leaves out the output. If the log of an application stored the fields of these `fs` entries, it holds content of files.
