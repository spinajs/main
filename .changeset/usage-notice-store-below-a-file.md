---
"@spinajs/usage": patch
---

On Linux and macOS, a home or config path that is a regular file (for example `HOME=/dev/null`) no longer hides the usage notice: there is no `usage.json` to read there, so the store counts as empty, as it already did on Windows. Such a machine prints the notice on every start and still sends nothing, because the store cannot be written.
