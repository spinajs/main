---
"@spinajs/cli": patch
---

When a command fails, the `CLI` logger gets the error itself with the text "Command failed", and no longer only the message of the error. A target that prints `${error:stack}`, and the JSON targets, show the stack and the cause of the error. The error output still prints the message alone.
