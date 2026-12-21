---
"@spinajs/fs-onedrive": patch
---

`fsOneDrive`: Graph calls no longer go to `/v1.0/v1.0/`, the token is sent to a `fs.onedrive.graph_endpoint` outside the known Graph hosts, `GRAPH_SCOPE` can be redeclared in a subclass, and `driveRoot()`/`itemPath()` build encoded item paths.
