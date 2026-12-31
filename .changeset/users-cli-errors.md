---
"@spinajs/users": major
---

A failed `rbac:user-create`, `rbac:user-find`, `rbac:user-activate`, `rbac:user-ban` or `rbac:user-delete` command now throws, so `spinajs` prints the message to stderr and exits with code 255, as it does for every other command. Before, the command logged the error to the `rbac` logger and the exit code was 1. The whole error, with its cause, goes to the `CLI` logger. Migration: in scripts test for "not 0" instead of `-eq 1`. Code that calls `execute()` of a command itself must handle the rejection.
