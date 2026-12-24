---
"@spinajs/configuration-common": patch
---

`${user}` expands to `''` when the process user has no passwd entry, as in a container started with an arbitrary uid. It threw `uv_os_get_passwd returned ENOENT`, so a log layout with `${user}` failed on every entry.
