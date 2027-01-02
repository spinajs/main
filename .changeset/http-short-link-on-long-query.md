---
"@spinajs/http": patch
---

PagedOk sends only rel="next" when its links are longer than 2048 characters together, so a list with a long filter stays under the 4 KB header buffer of a proxy. X-Total-Count and Content-Range are unchanged.
