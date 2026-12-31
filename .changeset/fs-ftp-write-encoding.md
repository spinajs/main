---
"@spinajs/fs-ftp": major
---

Breaking: `write()` and `append()` honour `encoding`, as the local, S3 and OneDrive providers do. A string is stored in the given encoding, UTF-8 without one, and a `Buffer` or `Uint8Array` is stored unchanged. Until now a string was always sent as UTF-8, and bytes passed together with an encoding were decoded to text on the way.

What to do: look for `write()` and `append()` calls on an FTP provider that pass an encoding other than `utf8`. The file now holds that encoding, for example latin1 bytes for `write('report.csv', text, 'latin1')`; leave the argument out to keep UTF-8. Bytes passed with `base64` or `hex` were stored as that text and are stored unchanged now: pass `buffer.toString('base64')` without an encoding to keep the text. A file that `append()` extends with another encoding than it was written in ends up mixed. Calls without an encoding, and strings with `utf8`, send the same bytes as before. A subclass that overrides `_bytes()` gets the encoding as its second argument and returns a `Buffer`.
