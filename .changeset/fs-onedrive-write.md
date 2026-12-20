---
"@spinajs/fs-onedrive": minor
---

`fsOneDrive` implements `write`, `upload`, `writeStream`, `append` and `mkdir`. Files above `simpleUploadLimit` and exclusive uploads go through a Graph upload session, which needs the application permission `Sites.ReadWrite.All`.
