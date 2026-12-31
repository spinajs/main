---
"@spinajs/fs-s3": major
---

`readStream(path, encoding)` decodes with Node, as the other file systems do, instead of `iconv-lite`, which is no longer a dependency. A byte order mark at the start of an object is no longer removed.

**Migration:** when your objects may start with a byte order mark, strip `\uFEFF` from the first chunk or line. For an encoding Node does not know, which only a cast let through, call `readStream(path)` without one and pipe it through a decoder of your own.
