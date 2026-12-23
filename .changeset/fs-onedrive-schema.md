---
"@spinajs/fs-onedrive": patch
---

`fs.onedrive.aad_endpoint` and `fs.onedrive.graph_endpoint` are checked as URLs at boot and default to the public Microsoft cloud endpoints from the new `FS_ONEDRIVE_CONFIGURATION_SCHEMA`.
