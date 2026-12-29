---
"@spinajs/configuration": patch
---

An application in a folder whose path holds glob syntax, such as `app[x]`, `app{a,b}` or `app+(a)`, now finds its config files and those of the installed packages. It started without them and without a message.
