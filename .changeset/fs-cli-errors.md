---
"@spinajs/fs": major
---

A failed `fs-*` command (`fs-cp`, `fs-rm`, `fs-zip` and the others) now throws, so `spinajs` prints the message to stderr and exits with code 255, as it does for every other command. Before, the command logged the error to the `fs` logger and the exit code was 1. The whole error, with its cause, goes to the `CLI` logger. The message no longer names path and file system by itself; S3 answers some refused requests with only `UnknownError`. Migration: in scripts test for "not 0" instead of `-eq 1`. `xargs` stops at the first command that exits with 255, so where a run must go on after a failure use `xargs -n1 sh -c 'spinajs fs-rm uploads "$1" || exit 1' _`. Code that calls `execute()` of a command itself must handle the rejection.
