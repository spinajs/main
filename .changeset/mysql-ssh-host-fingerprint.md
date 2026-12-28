---
"@spinajs/orm": patch
"@spinajs/orm-mysql": patch
---

`SSH.HostFingerprint` (`SHA256:...`) names the only host key `orm-driver-mysql-ssh` accepts from the bastion. Without it every key is still accepted, now with a warning at each connect. An error of the SSH tunnel after it opened is logged instead of dropped.
