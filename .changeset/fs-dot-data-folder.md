---
"@spinajs/fs": patch
---

`fsNative` with a `basePath` accepts a file or folder at its root whose name starts with two dots, such as the `..data` folder of a mounted Kubernetes secret. Before, it was refused as outside the base path.
