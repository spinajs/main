---
"@spinajs/client": patch
---

`generate:client` writes controllers in an order that does not depend on the language settings of the machine. Names that mix upper and lower case (`APIController`, `AccountsController`) may change places once in a committed client: regenerate it.
