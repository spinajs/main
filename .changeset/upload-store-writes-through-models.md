---
"@spinajs/upload": patch
---

`UploadStore` builds every statement on the upload tables from the models of those tables (`UploadSession`, `UploadPart`, `UploadBlob`) instead of raw statements on the connection. Each state change is still one conditional `UPDATE`. Write observers, bulk update hooks and a history registered on these models now see the writes.
