---
"@spinajs/msgraph": minor
---

`GraphClient.files` (`GraphFiles`): list, read, download, upload, copy, move and delete files and folders in the user's OneDrive or in any drive by id, with upload sessions over 4 MiB, the size cap checked before a transfer, and validated, encoded drive paths and Graph ids (`drivePath`, `graphId`). `GraphRequest.once` keeps a `PUT` or `DELETE` from being sent again after 503 or 504; uploads use it where a second send would store the file twice.
