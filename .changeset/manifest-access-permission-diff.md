---
"@spinajs/manifest": patch
---

`spinajs manifest:diff` reads the permissions of one `@Access` or `@SocketAccess` as the run time does: any of them is enough. A permission added to the list of a route is now a row of the `authz` section marked as a widening, and `--fail-on widening` fails on it; before, it passed unseen. A permission taken off the list, of a route or of a socket command, is no longer called a widening, and `--fail-on widening` passes. The report prints `note:read OR note:write` where it printed `AND`.
