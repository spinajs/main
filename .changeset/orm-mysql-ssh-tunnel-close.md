---
"@spinajs/orm-mysql": patch
---

`disconnect()` of `orm-driver-mysql-ssh` ends the SSH tunnel also when the pool fails to close, for example because the database went away first; the tunnel stayed open before and kept the process alive.
