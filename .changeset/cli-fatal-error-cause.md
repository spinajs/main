---
"@spinajs/cli": patch
---

When a command fails, the `CLI` logger gets the error itself with the text "Command failed", and no longer only the message of the error. A target that prints `${error}`, and the JSON targets, show the stack and the cause, such as the S3 or FTP error behind a failed copy. The error output still prints the message alone.
