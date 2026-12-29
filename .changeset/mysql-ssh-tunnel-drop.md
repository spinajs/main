---
"@spinajs/orm-mysql": patch
---

`orm-driver-mysql-ssh` recovers when the SSH connection to the bastion closes: a statement that ran over it no longer hangs, and later statements open a new tunnel instead of failing with "Not connected". A subclass can call the now protected `forwardedStream()`.
