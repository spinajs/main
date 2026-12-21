---
"@spinajs/fs-onedrive": patch
---

`copy()` and `move()` to another provider refuse the same item also when the destination is a wrapper whose backend is another provider, such as `fsTenant` for a tenant with a dedicated OneDrive provider. Before, the file was downloaded and uploaded onto itself, and `move()` then rejected because the source had changed. The destination's `exists()` and `stat()` are now asked for every other provider.
