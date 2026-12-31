---
"@spinajs/fs": patch
---

`FileInfoService.getInfoFromStream()` returns the metadata, or rejects with `IOFail`, also when exiftool stops reading before the stream ends.
