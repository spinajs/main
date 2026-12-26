---
"@spinajs/configuration": patch
---

In the browser, `merge()` on a path such as `__proto__` changes nothing. It used to write the value into every object of the page.
